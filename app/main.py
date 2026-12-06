"""FastAPI application and HTTP API for YourTube Manager."""

from __future__ import annotations

import base64
import json
import logging
import mimetypes
import re
import shutil
import tempfile
import zipfile
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from . import archive_manager, config, db, errors, library, media_health, media_naming, media_servers, updater, youtube
from .downloader import (
    DownloadManager,
    archive_ids,
    extract_video_id,
    is_video_known,
)
from .scheduler import Services, compute_next_check, validate_cron

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
)
log = logging.getLogger("yourtube-manager")

STATIC_DIR = Path(__file__).parent / "static"

# Settings the web UI is allowed to change (paths/informational fields excluded).
SPONSORBLOCK_CATEGORIES = {
    "sponsor",
    "selfpromo",
    "interaction",
    "intro",
    "outro",
    "preview",
    "music_offtopic",
    "filler",
    "poi_highlight",
}

ONBOARDING_META_KEY = "onboarding_complete_v1"
DOWNLOAD_ACK_META_KEY = "download_setup_acknowledged_for"
BACKUP_FORMAT = "yourtube-manager-config-backup"
BACKUP_FORMAT_VERSION = 1
BACKUP_MAX_BYTES = 2 * 1024 * 1024 * 1024

SETTINGS_WHITELIST = {
    "download_dir",
    "naming_template",
    "restrict_filenames",
    "windows_filenames",
    "format_selector",
    "merge_output_format",
    "max_concurrent",
    "rate_limit",
    "retries",
    "fragment_retries",
    "concurrent_fragments",
    "sleep_requests",
    "sleep_interval",
    "max_sleep_interval",
    "player_client",
    "sponsorblock_enabled",
    "sponsorblock_categories",
    "write_thumbnail",
    "convert_thumbnails",
    "embed_metadata",
    "embed_thumbnail",
    "use_archive",
    "cookies_enabled",
    "default_interval_minutes",
    "default_max_videos",
    "default_dateafter_days",
    "auto_update_enabled",
    "auto_update_time",
    "media_scan_after_download",
    "media_scan_delay_seconds",
    "auto_sync_enabled",
    "plex_url",
    "plex_token",
    "plex_sections",
    "jellyfin_url",
    "jellyfin_api_key",
    "jellyfin_enabled",
    "jellyfin_sections",
    "media_tls_verify",
}


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------


class AddChannelRequest(BaseModel):
    url: str
    auto_download: bool = True
    backlog_mode: str = "last_n"
    backlog_count: int = Field(10, ge=1, le=1000)
    backlog_after_date: str | None = None


class ChannelPatch(BaseModel):
    name: str | None = None
    auto_download: bool | None = None
    enabled: bool | None = None
    schedule_mode: str | None = None
    interval_minutes: int | None = Field(None, ge=5, le=10080)
    cron: str | None = None
    max_videos: int | None = Field(None, ge=1, le=60)
    dateafter_days: int | None = Field(None, ge=0, le=3650)
    naming_template: str | None = None


class JobRequest(BaseModel):
    url: str | None = None
    urls: list[str] | None = None
    force: bool = False


class ImportChannelsRequest(BaseModel):
    content: str
    auto_download: bool = True


class ImportArchiveRequest(BaseModel):
    content: str


class MediaTestRequest(BaseModel):
    server: str
    url: str | None = None
    token: str | None = None
    verify: bool | None = None


class MediaScanRequest(BaseModel):
    server: str = "both"


class PreviewRequest(BaseModel):
    template: str


class PathTestRequest(BaseModel):
    path: str | None = None


class SettingsUpdateRequest(BaseModel):
    values: dict[str, Any]


class SubscriptionSelection(BaseModel):
    channel_id: str
    auto_download: bool = False
    name: str | None = None
    url: str | None = None
    handle: str | None = None
    thumbnail: str | None = None
    description: str | None = None


class ImportSubscriptionsRequest(BaseModel):
    items: list[SubscriptionSelection]


class CookiesPasteRequest(BaseModel):
    content: str


class NamingApplyItem(BaseModel):
    id: str
    title: str


class NamingApplyRequest(BaseModel):
    server: str
    items: list[NamingApplyItem]
    dry_run: bool = False


class ArchiveIdsRequest(BaseModel):
    ids: list[str]


class ArchiveIndexStartRequest(BaseModel):
    retry_failed: bool = False


class LibraryRenameRequest(BaseModel):
    title: str | None = None
    filename: str | None = None
    rename_thumbnail: bool = True


class LibraryIdentifyStartRequest(BaseModel):
    scope: str = "all"
    channel: str | None = None
    mode: str = "identify"


class LibraryMetadataUpdateRequest(BaseModel):
    scope: str = "all"
    channel: str | None = None
    dry_run: bool = False


class LibraryVideoIdRequest(BaseModel):
    video_id: str


class LibraryKeysRequest(BaseModel):
    keys: list[str]


class LibraryBulkDeleteRequest(LibraryKeysRequest):
    remove_from_archive: bool = False


# ---------------------------------------------------------------------------
# App lifecycle
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    config.ensure_dirs()
    db.init_db()
    manager = DownloadManager()
    services = Services(manager)
    manager._on_complete = services.on_download_complete
    library.set_metadata_queue_hook(manager.enqueue_metadata)
    archive = archive_manager.ArchiveManager()
    app.state.manager = manager
    app.state.services = services
    app.state.archive = archive
    try:
        archive.sync()
    except Exception:  # noqa: BLE001
        log.exception("Could not synchronize archive index at startup")
    try:
        filled = db.backfill_job_filepaths()
        if filled:
            log.info("Filled %s saved file path(s) on completed jobs", filled)
        videos_filled = db.backfill_video_filepaths()
        if videos_filled:
            log.info("Filled %s saved file path(s) on videos", videos_filled)
        db.backfill_video_log()
    except Exception:  # noqa: BLE001
        log.exception("Could not backfill saved file paths")
    try:
        removed = db.dedupe_jobs()
        if removed:
            log.info("Removed %s duplicate job row(s)", removed)
    except Exception:  # noqa: BLE001
        log.exception("Could not deduplicate job history at startup")
    manager.start()
    services.start()
    library.DURATION_PROBER.start()
    library.AVATAR_BACKFILLER.start()
    log.info("YourTube Manager started (yt-dlp %s)", updater.current_version())
    try:
        yield
    finally:
        services.shutdown()
        try:
            app.state.archive.stop()
        except Exception:  # noqa: BLE001
            pass
        try:
            library.IDENTIFIER.stop()
        except Exception:  # noqa: BLE001
            pass
        try:
            library.DURATION_PROBER.stop()
        except Exception:  # noqa: BLE001
            pass
        try:
            library.AVATAR_BACKFILLER.stop()
        except Exception:  # noqa: BLE001
            pass
        manager.stop()
        log.info("YourTube Manager stopped")


app = FastAPI(title=config.APP_NAME, version="0.1.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.middleware("http")
async def basic_auth(request: Request, call_next):
    if not config.AUTH_PASSWORD or request.url.path == "/api/health":
        return await call_next(request)
    header = request.headers.get("authorization", "")
    if header.lower().startswith("basic "):
        try:
            decoded = base64.b64decode(header.split(" ", 1)[1]).decode("utf-8")
            _, _, password = decoded.partition(":")
            import hmac

            if hmac.compare_digest(password, config.AUTH_PASSWORD):
                return await call_next(request)
        except (ValueError, UnicodeDecodeError):
            pass
    return Response(
        status_code=401,
        headers={"WWW-Authenticate": 'Basic realm="YourTube Manager"'},
        content="Authentication required",
    )


def _manager() -> DownloadManager:
    return app.state.manager


def _services() -> Services:
    return app.state.services


def _archive() -> archive_manager.ArchiveManager:
    return app.state.archive


# ---------------------------------------------------------------------------
# Status / settings
# ---------------------------------------------------------------------------


def _disk_info(path: str) -> dict | None:
    try:
        usage = shutil.disk_usage(path)
        return {
            "total": usage.total,
            "used": usage.used,
            "free": usage.free,
            "percent": round(usage.used / usage.total * 100, 1) if usage.total else 0,
        }
    except OSError:
        return None


def _settings_payload() -> dict:
    settings = db.get_all_settings()
    download_dir = str(settings.get("download_dir") or "")
    cookies_path = Path(str(settings.get("cookies_path") or ""))
    archive_path = Path(str(settings.get("archive_path") or ""))
    settings["_meta"] = {
        "config_dir": str(config.CONFIG_DIR),
        "download_dir_exists": Path(download_dir).is_dir(),
        "download_dir_writable": _is_writable(Path(download_dir)),
        "cookies_present": cookies_path.is_file(),
        "archive_present": archive_path.is_file(),
        "archive_count": len(archive_ids(str(archive_path))) if archive_path.is_file() else 0,
        "auth_enabled": bool(config.AUTH_PASSWORD),
    }
    return settings


def _is_writable(path: Path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".yourtube-manager-write-test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        return True
    except OSError:
        return False


def _mount_points() -> list[Path]:
    """Return the mount points visible inside the container.

    Bind mounts made by Docker appear here, which lets us tell the difference
    between a real media volume and an empty directory baked into the image.
    """
    points: list[Path] = []
    try:
        with open("/proc/self/mountinfo", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    mount_point = line.split(" - ", 1)[0].split()[4]
                    points.append(Path(mount_point))
                except (IndexError, ValueError):
                    continue
    except OSError:
        pass
    return points


def _running_in_container() -> bool:
    return Path("/.dockerenv").exists() or str(config.CONFIG_DIR) == "/config"


def _is_persistent_download_path(path: Path) -> bool:
    """True when the download folder lives on a mounted volume, not the image layer."""
    if not _running_in_container():
        return True
    try:
        resolved = path.resolve()
    except OSError:
        resolved = path
    for mount_point in _mount_points():
        if mount_point == Path("/"):
            continue
        try:
            resolved.relative_to(mount_point)
        except ValueError:
            continue
        return True
    return False


def _onboarding_payload(force: bool = False) -> dict[str, Any]:
    settings = db.get_all_settings()
    download_dir = str(settings.get("download_dir") or "")
    path = Path(download_dir)
    writable = _is_writable(path)
    exists = path.is_dir()
    in_container = _running_in_container()
    persistent = _is_persistent_download_path(path)
    acknowledged_for = str(db.get_meta(DOWNLOAD_ACK_META_KEY, "") or "")
    acknowledged = acknowledged_for == download_dir
    download_ready = exists and writable and (persistent or acknowledged)
    disk = _disk_info(download_dir) if download_ready else None

    complete = bool(db.get_meta(ONBOARDING_META_KEY, False))
    channel_count = db.query_one("SELECT COUNT(*) AS n FROM channels")
    job_count = db.query_one("SELECT COUNT(*) AS n FROM jobs")
    archive_path = Path(str(settings.get("archive_path") or ""))
    cookies_path = Path(str(settings.get("cookies_path") or ""))
    archive_count = len(archive_ids(str(archive_path))) if archive_path.is_file() else 0
    has_existing_data = bool(
        (channel_count and channel_count["n"])
        or (job_count and job_count["n"])
        or archive_count
        or cookies_path.is_file()
    )

    # Anyone upgrading an existing install has already been through the app;
    # silently mark onboarding done instead of dropping them into a wizard.
    # A forced review (used for testing the wizard) bypasses this and leaves
    # the stored completion state untouched.
    if not complete and has_existing_data and not force:
        db.set_meta({ONBOARDING_META_KEY: True})
        complete = True

    return {
        "required": True if force else not complete,
        "complete": complete,
        "forced": force,
        "existing_install": has_existing_data,
        "setup_required": not download_ready,
        "download": {
            "path": download_dir,
            "exists": exists,
            "writable": writable,
            "persistent": persistent,
            "acknowledged": acknowledged,
            "ready": download_ready,
            "in_container": in_container,
            "disk": disk,
        },
    }


@app.get("/api/onboarding")
def onboarding_status(force: bool = False):
    return _onboarding_payload(force=force)


@app.post("/api/onboarding/complete")
def onboarding_complete():
    db.set_meta({ONBOARDING_META_KEY: True})
    return {"ok": True, **_onboarding_payload()}


@app.post("/api/onboarding/acknowledge-download")
def onboarding_acknowledge_download():
    settings = db.get_all_settings()
    db.set_meta({DOWNLOAD_ACK_META_KEY: str(settings.get("download_dir") or "")})
    return {"ok": True, **_onboarding_payload()}


# ---------------------------------------------------------------------------
# Configuration backup / restore
# ---------------------------------------------------------------------------


def _backup_config_entries() -> list[tuple[Path, Path]]:
    """Files in /config that belong in a full backup (excluding live DB sidecars)."""
    skip = {"manager.db", "manager.db-wal", "manager.db-shm", "manager.db-journal"}
    entries: list[tuple[Path, Path]] = []
    for path in sorted(config.CONFIG_DIR.rglob("*")):
        if not path.is_file():
            continue
        relative = path.relative_to(config.CONFIG_DIR)
        if relative.as_posix() in skip:
            continue
        entries.append((path, relative))
    return entries


def _unlink_quietly(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


@app.get("/api/backup/export")
def export_database_backup():
    timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    filename = f"yourtube-manager-backup-{timestamp}.zip"
    tmp = tempfile.NamedTemporaryFile(prefix="ytm-backup-", suffix=".zip", delete=False)
    tmp.close()
    zip_path = Path(tmp.name)
    try:
        entries = _backup_config_entries()
        with tempfile.TemporaryDirectory(prefix="ytm-backup-db-") as tmpdir:
            db_snapshot = Path(tmpdir) / "manager.db"
            db.backup_database(db_snapshot)
            manifest = {
                "format": BACKUP_FORMAT,
                "format_version": BACKUP_FORMAT_VERSION,
                "app": config.APP_NAME,
                "app_version": "0.1.0",
                "created_at": db.iso(),
                "includes": ["manager.db", *[rel.as_posix() for _, rel in entries]],
            }
            with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.writestr(
                    "manifest.json",
                    json.dumps(manifest, indent=2).encode("utf-8"),
                )
                archive.write(db_snapshot, "manager.db")
                for path, relative in entries:
                    archive.write(path, relative.as_posix())
        return FileResponse(
            zip_path,
            media_type="application/zip",
            filename=filename,
            background=BackgroundTask(_unlink_quietly, zip_path),
        )
    except Exception:
        _unlink_quietly(zip_path)
        raise


def _extract_backup(zip_path: Path, target: Path) -> dict[str, Any]:
    try:
        with zipfile.ZipFile(zip_path) as archive:
            infos = archive.infolist()
            total = 0
            for info in infos:
                name = info.filename
                if not name:
                    continue
                if "\\" in name:
                    raise HTTPException(400, "Backup contains unsafe file paths")
                member = Path(name)
                if member.is_absolute() or ".." in member.parts:
                    raise HTTPException(400, "Backup contains unsafe file paths")
                if (info.external_attr >> 16) & 0o170000 == 0o120000:
                    raise HTTPException(400, "Backup contains unsupported symbolic links")
                total += info.file_size
                if total > BACKUP_MAX_BYTES:
                    raise HTTPException(413, "Backup is too large to import")
            try:
                manifest = json.loads(
                    archive.read("manifest.json").decode("utf-8")
                )
            except KeyError as exc:
                raise HTTPException(
                    400, "This zip is not a YourTube Manager backup (manifest.json is missing)"
                ) from exc
            except (ValueError, UnicodeDecodeError) as exc:
                raise HTTPException(400, "Backup manifest is not valid JSON") from exc
            if manifest.get("format") != BACKUP_FORMAT:
                raise HTTPException(
                    400, "This zip is not a YourTube Manager backup"
                )
            try:
                version = int(manifest.get("format_version") or 0)
            except (TypeError, ValueError) as exc:
                raise HTTPException(400, "Backup format version is invalid") from exc
            if version > BACKUP_FORMAT_VERSION:
                raise HTTPException(
                    400,
                    "This backup was created by a newer version of YourTube Manager",
                )

            for info in infos:
                if info.is_dir():
                    continue
                destination = target / info.filename
                destination.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(info) as source, destination.open("wb") as output:
                    shutil.copyfileobj(source, output)
            return manifest
    except zipfile.BadZipFile as exc:
        raise HTTPException(400, "The uploaded file is not a valid zip archive") from exc


def _restore_config_files(source_dir: Path) -> None:
    skip = {
        "manager.db",
        "manifest.json",
        "manager.db-wal",
        "manager.db-shm",
        "manager.db-journal",
    }
    incoming: dict[Path, Path] = {}
    for path in source_dir.rglob("*"):
        if not path.is_file():
            continue
        relative = path.relative_to(source_dir)
        if relative.as_posix() in skip:
            continue
        incoming[relative] = path

    # A full restore is 1:1: remove files that are not present in the backup,
    # except for the live database and its SQLite sidecar files.
    for current in list(config.CONFIG_DIR.rglob("*")):
        if not current.is_file():
            continue
        relative = current.relative_to(config.CONFIG_DIR)
        if relative.as_posix() in skip:
            continue
        if relative not in incoming:
            current.unlink(missing_ok=True)

    for relative, source in incoming.items():
        destination = config.CONFIG_DIR / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)

    # Tidy up directories that only existed for files removed above.
    directories = sorted(
        (path for path in config.CONFIG_DIR.rglob("*") if path.is_dir()),
        key=lambda path: len(path.parts),
        reverse=True,
    )
    for directory in directories:
        try:
            directory.rmdir()
        except OSError:
            pass


@app.post("/api/backup/import")
async def import_database_backup(file: UploadFile = File(...)):
    if not (file.filename or "").lower().endswith(".zip"):
        raise HTTPException(400, "Upload the .zip backup file created by the export option")
    tmp = tempfile.NamedTemporaryFile(prefix="ytm-import-", suffix=".zip", delete=False)
    try:
        size = 0
        with tmp:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > BACKUP_MAX_BYTES:
                    raise HTTPException(413, "Backup is too large to import")
                tmp.write(chunk)
        zip_path = Path(tmp.name)
        if not zipfile.is_zipfile(zip_path):
            raise HTTPException(400, "The uploaded file is not a valid zip archive")
        with tempfile.TemporaryDirectory(prefix="ytm-import-extract-") as tmpdir:
            extracted = Path(tmpdir)
            manifest = _extract_backup(zip_path, extracted)
            database_file = extracted / "manager.db"
            if not database_file.is_file():
                raise HTTPException(400, "Backup does not contain manager.db")
            try:
                db.restore_database(database_file)
            except ValueError as exc:
                raise HTTPException(400, str(exc)) from exc
            _restore_config_files(extracted)
            db.init_db()
            youtube.clear_cache()
            media_health.invalidate()
            try:
                _archive().sync(force=True)
            except Exception:  # noqa: BLE001
                log.exception("Could not synchronize archive after backup import")
            try:
                _services().reschedule_auto_update()
            except Exception:  # noqa: BLE001
                log.exception("Could not reschedule auto-update after backup import")
            try:
                _services().refresh_media_health_async(force=True)
            except Exception:  # noqa: BLE001
                log.exception("Could not refresh media health after backup import")
            settings = db.get_all_settings()
            channels = db.query_one("SELECT COUNT(*) AS n FROM channels")
            archive_count = len(
                archive_ids(str(settings.get("archive_path") or ""))
            ) if Path(str(settings.get("archive_path") or "")).is_file() else 0
            return {
                "ok": True,
                "message": "Backup restored successfully",
                "restart_required": True,
                "manifest": manifest,
                "counts": {
                    "channels": channels["n"] if channels else 0,
                    "archive": archive_count,
                },
            }
    finally:
        _unlink_quietly(Path(tmp.name))


@app.get("/api/health")
def health():
    return {"ok": True, "version": "0.1.0"}


@app.get("/api/status")
def status():
    settings = db.get_all_settings()
    counts = db.job_counts()
    channels = db.list_channels()
    version = updater.current_version()
    latest = str(settings.get("latest_version") or "")
    next_checks = [
        c["next_check_at"]
        for c in channels
        if c.get("enabled")
        and c.get("auto_download")
        and c.get("schedule_mode") != "manual"
        and c.get("next_check_at")
    ]
    completed_today = db.query_one(
        "SELECT COUNT(*) AS n FROM jobs WHERE status='completed' AND date(finished_at) = date('now')"
    )
    return {
        "app_version": "0.1.0",
        "ytdlp_version": version,
        "latest_ytdlp": latest,
        "update_available": updater.is_newer(latest, version) if latest else False,
        "last_update_check": settings.get("last_update_check") or "",
        "last_update_result": settings.get("last_update_result"),
        "last_media_scan": settings.get("last_media_scan") or "",
        "media": media_health.cached_snapshot(settings),
        "queue": counts,
        "channels": {
            "total": len(channels),
            "enabled": sum(1 for c in channels if c.get("enabled")),
            "auto_download": sum(
                1 for c in channels if c.get("enabled") and c.get("auto_download")
            ),
        },
        "downloads_today": completed_today["n"] if completed_today else 0,
        "next_check_at": min(next_checks) if next_checks else None,
        "download_dir": settings.get("download_dir"),
        "disk": _disk_info(str(settings.get("download_dir") or "/")),
        "cookies": {
            **youtube.cookie_status(str(settings.get("cookies_path") or "")),
            "enabled": bool(settings.get("cookies_enabled", True)),
        },
        "auth_enabled": bool(config.AUTH_PASSWORD),
        "config_dir": str(config.CONFIG_DIR),
        "server_time": db.iso(),
    }


@app.get("/api/settings")
def get_settings():
    return _settings_payload()


@app.put("/api/settings")
def update_settings(payload: SettingsUpdateRequest):
    incoming = payload.values or {}
    current = db.get_all_settings()
    cleaned: dict[str, Any] = {}
    for key, value in incoming.items():
        if key not in SETTINGS_WHITELIST:
            continue
        cleaned[key] = value

    if "download_dir" in cleaned:
        path = str(cleaned["download_dir"] or "").strip()
        if not path or not path.startswith("/"):
            raise HTTPException(400, "Download path must be an absolute path")
        cleaned["download_dir"] = path
        try:
            Path(path).mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise HTTPException(400, f"Cannot create download directory: {exc}") from exc

    if "naming_template" in cleaned:
        template = str(cleaned["naming_template"] or "").strip()
        if not template:
            raise HTTPException(400, "Naming template cannot be empty")
        if template.startswith("/") or ".." in template:
            raise HTTPException(400, "Naming template must be relative and cannot contain '..'")
        cleaned["naming_template"] = template

    if "auto_update_time" in cleaned:
        value = str(cleaned.get("auto_update_time") or "")
        if not re.fullmatch(r"([01]?\d|2[0-3]):[0-5]\d", value):
            raise HTTPException(400, "Update time must use HH:MM (24-hour) format")

    for key, low, high in (
        ("max_concurrent", 1, 6),
        ("default_interval_minutes", 5, 10080),
        ("default_max_videos", 1, 60),
        ("default_dateafter_days", 0, 3650),
        ("media_scan_delay_seconds", 5, 3600),
        ("retries", 0, 20),
        ("fragment_retries", 0, 50),
        ("concurrent_fragments", 1, 8),
    ):
        if key in cleaned:
            try:
                number = int(cleaned[key])
            except (TypeError, ValueError) as exc:
                raise HTTPException(400, f"{key} must be a number") from exc
            cleaned[key] = max(low, min(high, number))

    if "plex_sections" in cleaned:
        value = cleaned["plex_sections"]
        if not isinstance(value, list):
            raise HTTPException(400, "plex_sections must be a list")
        cleaned["plex_sections"] = [str(item) for item in value]

    if "jellyfin_sections" in cleaned:
        value = cleaned["jellyfin_sections"]
        if not isinstance(value, list):
            raise HTTPException(400, "jellyfin_sections must be a list")
        cleaned["jellyfin_sections"] = [str(item) for item in value]

    if "merge_output_format" in cleaned:
        value = str(cleaned["merge_output_format"] or "")
        if value not in ("", "mp4", "mkv", "webm"):
            raise HTTPException(400, "Unsupported merge container")

    if "rate_limit" in cleaned:
        cleaned["rate_limit"] = str(cleaned["rate_limit"] or "").strip()
    if "format_selector" in cleaned:
        cleaned["format_selector"] = str(cleaned["format_selector"] or "").strip()
        if not cleaned["format_selector"]:
            raise HTTPException(400, "Format selector cannot be empty")

    if "sponsorblock_categories" in cleaned:
        value = cleaned["sponsorblock_categories"]
        if not isinstance(value, list):
            raise HTTPException(400, "sponsorblock_categories must be a list")
        cleaned["sponsorblock_categories"] = [
            str(item)
            for item in value
            if str(item) in SPONSORBLOCK_CATEGORIES
        ]

    for key in (
        "restrict_filenames",
        "windows_filenames",
        "sponsorblock_enabled",
        "write_thumbnail",
        "embed_metadata",
        "embed_thumbnail",
        "use_archive",
        "cookies_enabled",
        "auto_update_enabled",
        "media_scan_after_download",
        "auto_sync_enabled",
        "jellyfin_enabled",
        "media_tls_verify",
    ):
        if key in cleaned:
            cleaned[key] = bool(cleaned[key])

    updated = db.set_settings(cleaned)
    if any(
        key.startswith("plex_")
        or key.startswith("jellyfin_")
        or key == "media_tls_verify"
        for key in cleaned
    ):
        media_health.invalidate()
        _services().refresh_media_health_async(force=True)
    if any(
        key in cleaned
        for key in ("auto_update_enabled", "auto_update_time")
    ):
        _services().reschedule_auto_update()
    if "archive_path" in cleaned:
        db.ensure_default_archive()
    return {"ok": True, "settings": _settings_payload(), "changed": list(cleaned)}


@app.post("/api/settings/test-path")
def test_path(payload: PathTestRequest):
    path = Path(payload.path or db.get_setting("download_dir") or "/downloads").expanduser()
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".yourtube-manager-write-test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
    except OSError as exc:
        return {"ok": False, "error": str(exc), "path": str(path)}
    return {
        "ok": True,
        "path": str(path),
        "disk": _disk_info(str(path)),
        "resolved": str(path.resolve()),
    }


# ---------------------------------------------------------------------------
# Cookies
# ---------------------------------------------------------------------------


def _save_cookie_text(text: str) -> tuple[Path, int]:
    if not text.strip():
        raise HTTPException(400, "Cookie data is empty")
    if len(text.encode("utf-8", errors="replace")) > 5 * 1024 * 1024:
        raise HTTPException(400, "Cookie data is too large")
    if "\t" not in text:
        raise HTTPException(400, "This does not look like a Netscape cookies.txt file")
    settings = db.get_all_settings()
    target = Path(str(settings.get("cookies_path") or config.COOKIES_DEFAULT))
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")
    db.set_settings({"cookies_enabled": True})
    youtube.clear_cache()
    count = sum(
        1
        for line in text.splitlines()
        if line.strip() and not line.startswith("#") and "\t" in line
    )
    return target, count


@app.post("/api/cookies")
async def upload_cookies(file: UploadFile = File(...)):
    raw = await file.read()
    if not raw:
        raise HTTPException(400, "Cookie file is empty")
    if len(raw) > 5 * 1024 * 1024:
        raise HTTPException(400, "Cookie file is too large")
    text = raw.decode("utf-8", errors="replace")
    target, count = _save_cookie_text(text)
    return {"ok": True, "path": str(target), "cookies": count}


@app.post("/api/youtube/cookies")
def paste_cookies(payload: CookiesPasteRequest):
    target, count = _save_cookie_text(payload.content)
    settings = db.get_all_settings()
    status = youtube.login_status(str(settings.get("cookies_path") or ""))
    return {
        "ok": True,
        "path": str(target),
        "cookies": count,
        "youtube": status,
    }


@app.delete("/api/cookies")
def delete_cookies():
    settings = db.get_all_settings()
    target = Path(str(settings.get("cookies_path") or config.COOKIES_DEFAULT))
    try:
        target.unlink(missing_ok=True)
    except OSError as exc:
        raise HTTPException(400, f"Could not remove cookies: {exc}") from exc
    db.set_settings({"cookies_enabled": False})
    youtube.clear_cache()
    return {"ok": True}


@app.get("/api/youtube/status")
def youtube_status():
    settings = db.get_all_settings()
    status = youtube.login_status(str(settings.get("cookies_path") or ""))
    status["cookies_enabled"] = bool(settings.get("cookies_enabled", True))
    return status


@app.get("/api/youtube/subscriptions")
def youtube_subscriptions():
    settings = db.get_all_settings()
    cookies = str(settings.get("cookies_path") or "")
    if not youtube.cookies_usable(cookies):
        raise HTTPException(
            400,
            "No usable YouTube cookies. Sign in to YouTube and upload/paste cookies.txt first.",
        )
    try:
        # The status check that runs just before this normally populated the
        # cache, so reuse it for a consistent and fast list.
        subscriptions = youtube.fetch_subscriptions(cookies, force=False)
    except youtube.YouTubeError as exc:
        raise HTTPException(502, str(exc)) from exc

    existing = {
        channel["channel_id"]: channel
        for channel in db.list_channels()
        if channel.get("channel_id")
    }
    for subscription in subscriptions:
        channel = existing.get(subscription["channel_id"])
        subscription["added"] = channel is not None
        subscription["auto_download"] = bool(channel.get("auto_download")) if channel else False
        subscription["enabled"] = bool(channel.get("enabled")) if channel else False
    return {
        "ok": True,
        "count": len(subscriptions),
        "subscriptions": subscriptions,
    }


@app.post("/api/youtube/import-subscriptions")
def import_subscriptions(payload: ImportSubscriptionsRequest):
    settings = db.get_all_settings()
    existing_ids = {
        channel["channel_id"]
        for channel in db.list_channels()
        if channel.get("channel_id")
    }
    selected_urls = {
        channel["url"] for channel in db.list_channels()
    }
    now = datetime.now(timezone.utc)
    added = 0
    skipped = 0
    errors: list[str] = []
    seen: set[str] = set()
    for index, selection in enumerate(payload.items or []):
        channel_id = str(selection.channel_id or "").strip()
        if not channel_id or channel_id in seen:
            continue
        seen.add(channel_id)
        if not (channel_id.startswith("UC") and len(channel_id) >= 20):
            skipped += 1
            continue
        if channel_id in existing_ids:
            skipped += 1
            continue
        url = (selection.url or "").strip() or (
            f"https://www.youtube.com/channel/{channel_id}/videos"
        )
        if not url.startswith(("https://www.youtube.com/", "http://www.youtube.com/")):
            skipped += 1
            continue
        url = youtube.normalize_channel_url(url)
        if url in selected_urls:
            skipped += 1
            continue
        resolve_pending = not (selection.name and selection.url)
        try:
            db.add_channel(
                url=url,
                name=selection.name or channel_id,
                channel_id=channel_id,
                handle=selection.handle,
                thumbnail=selection.thumbnail,
                description=selection.description,
                auto_download=selection.auto_download,
                settings=settings,
                resolve_pending=resolve_pending,
                next_check_at=(
                    db.iso(now + timedelta(seconds=20 + min(index, 60) * 8))
                    if selection.auto_download
                    else None
                ),
            )
            existing_ids.add(channel_id)
            selected_urls.add(url)
            added += 1
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{selection.name or channel_id}: {exc}")
    return {
        "ok": True,
        "added": added,
        "skipped": skipped,
        "errors": errors[:10],
        "message": f"Added {added} subscription channel(s)"
        + (f", skipped {skipped}" if skipped else ""),
    }


# ---------------------------------------------------------------------------
# Search
# ---------------------------------------------------------------------------


@app.get("/api/search/channels")
def search_channels(q: str = "", limit: int = 12):
    settings = db.get_all_settings()
    try:
        results = youtube.search_channels(
            q, limit=max(1, min(limit, 30)), cookies_path=str(settings.get("cookies_path") or "")
        )
    except youtube.YouTubeError as exc:
        raise HTTPException(502, str(exc)) from exc
    existing = {c.get("channel_id") for c in db.list_channels() if c.get("channel_id")}
    for item in results:
        item["added"] = item.get("channel_id") in existing
    return {"results": results}


@app.get("/api/search/videos")
def search_videos(q: str = "", limit: int = 20):
    settings = db.get_all_settings()
    try:
        results = youtube.search_videos(
            q, limit=max(1, min(limit, 40)), cookies_path=str(settings.get("cookies_path") or "")
        )
    except youtube.YouTubeError as exc:
        raise HTTPException(502, str(exc)) from exc
    for item in results:
        item["known"] = is_video_known(item.get("video_id"), settings)
        item["duration_text"] = youtube.duration_text(item.get("duration"))
    return {"results": results}


@app.post("/api/channels/resolve")
def resolve_channel(payload: AddChannelRequest):
    try:
        info = youtube.resolve_channel(
            payload.url, cookies_path=str(db.get_setting("cookies_path") or "")
        )
    except youtube.YouTubeError as exc:
        raise HTTPException(502, str(exc)) from exc
    return {"channel": info}


# ---------------------------------------------------------------------------
# Channels
# ---------------------------------------------------------------------------


def _channels_payload() -> list[dict]:
    channels = db.list_channels()
    backlog_map = db.latest_backlogs_map()
    download_counts = {
        row["channel_pk"]: row["n"]
        for row in db.query(
            "SELECT channel_pk, COUNT(*) AS n FROM videos GROUP BY channel_pk"
        )
    }
    queue_counts = {
        (row["channel_pk"], row["status"]): row["n"]
        for row in db.query(
            "SELECT channel_pk, status, COUNT(*) AS n FROM jobs "
            "WHERE channel_pk IS NOT NULL AND status IN ('queued','running') "
            "GROUP BY channel_pk, status"
        )
    }
    for channel in channels:
        channel["downloaded_count"] = download_counts.get(channel["id"], 0)
        channel["queued_count"] = queue_counts.get((channel["id"], "queued"), 0)
        channel["running_count"] = queue_counts.get((channel["id"], "running"), 0)
        channel["enabled"] = bool(channel.get("enabled"))
        channel["auto_download"] = bool(channel.get("auto_download"))
        channel["resolve_pending"] = bool(channel.get("resolve_pending"))
        channel["latest_backlog"] = backlog_map.get(channel["id"])
    return channels


@app.get("/api/channels")
def list_channels():
    return {"channels": _channels_payload()}


@app.post("/api/channels")
def add_channel(payload: AddChannelRequest):
    raw = (payload.url or "").strip()
    if not raw:
        raise HTTPException(400, "Channel URL is required")
    mode = (payload.backlog_mode or "last_n").strip()
    if mode not in ("last_n", "from_date", "full"):
        raise HTTPException(400, "Invalid backlog mode")
    after_date = (payload.backlog_after_date or "").strip() or None
    if mode == "from_date":
        if not after_date:
            raise HTTPException(400, "A backlog start date is required")
        try:
            datetime.strptime(after_date, "%Y-%m-%d")
        except ValueError as exc:
            raise HTTPException(
                400, "Backlog start date must use YYYY-MM-DD"
            ) from exc
    else:
        after_date = None

    settings = db.get_all_settings()
    try:
        info = youtube.resolve_channel(
            raw, cookies_path=str(settings.get("cookies_path") or "")
        )
    except youtube.YouTubeError as exc:
        raise HTTPException(502, f"Could not resolve channel: {exc}") from exc

    existing = db.find_channel_by_url(info["url"])
    if not existing and info.get("channel_id"):
        row = db.query_one(
            "SELECT * FROM channels WHERE channel_id = ?", (info["channel_id"],)
        )
        existing = dict(row) if row else None
    if existing:
        return {"ok": True, "already_exists": True, "channel": existing}

    next_check = (
        db.iso(
            datetime.now(timezone.utc)
            + timedelta(
                minutes=max(5, int(settings.get("default_interval_minutes") or 360))
            )
        )
        if payload.auto_download
        else None
    )
    channel_pk = db.add_channel(
        url=info["url"],
        name=info.get("name") or info["url"],
        channel_id=info.get("channel_id"),
        handle=info.get("handle"),
        thumbnail=info.get("thumbnail"),
        description=info.get("description"),
        auto_download=payload.auto_download,
        settings=settings,
        next_check_at=next_check,
    )
    backlog = _services().start_backlog(
        channel_pk,
        mode,
        payload.backlog_count,
        after_date,
    )
    return {
        "ok": True,
        "channel": db.get_channel(channel_pk),
        "backlog": backlog,
        "message": "Channel added; initial backlog started",
    }


@app.get("/api/channels/videos")
def channel_videos(
    url: str,
    sort: str = "newest",
    offset: int = 0,
    limit: int = 60,
    refresh: bool = False,
):
    raw = (url or "").strip()
    if not raw or not youtube.looks_like_channel_url(raw):
        raise HTTPException(400, "A channel URL is required")
    if sort not in ("newest", "popular", "least"):
        raise HTTPException(400, "sort must be newest, popular or least")
    settings = db.get_all_settings()
    try:
        data = youtube.channel_videos_page(
            raw,
            sort=sort,
            offset=offset,
            limit=limit,
            cookies_path=str(settings.get("cookies_path") or ""),
            refresh=refresh,
        )
    except youtube.YouTubeError as exc:
        raise HTTPException(502, str(exc)) from exc
    for item in data.get("items", []):
        item["known"] = is_video_known(item.get("video_id"), settings)
    return data


@app.patch("/api/channels/{channel_pk}")
def patch_channel(channel_pk: int, payload: ChannelPatch):
    channel = db.get_channel(channel_pk)
    if not channel:
        raise HTTPException(404, "Channel not found")
    values: dict[str, Any] = {}
    for key in ("name", "schedule_mode", "naming_template"):
        value = getattr(payload, key)
        if value is not None:
            values[key] = value
    if payload.schedule_mode is not None:
        if payload.schedule_mode not in ("interval", "cron", "manual"):
            raise HTTPException(400, "schedule_mode must be interval, cron or manual")
    if payload.cron is not None:
        try:
            values["cron"] = validate_cron(payload.cron) if payload.cron.strip() else None
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
    for key in ("interval_minutes", "max_videos", "dateafter_days"):
        value = getattr(payload, key)
        if value is not None:
            values[key] = value
    for key in ("auto_download", "enabled"):
        value = getattr(payload, key)
        if value is not None:
            values[key] = 1 if value else 0
    if "naming_template" in values:
        template = str(values["naming_template"] or "").strip()
        if template.startswith("/") or ".." in template:
            raise HTTPException(400, "Template must be relative and cannot contain '..'")
        values["naming_template"] = template or None

    merged = {**channel, **values}
    settings = db.get_all_settings()
    if merged.get("auto_download") and merged.get("enabled"):
        values["next_check_at"] = compute_next_check(merged, settings)
    else:
        values["next_check_at"] = None
    db.update_channel(channel_pk, values)
    return {"ok": True, "channel": db.get_channel(channel_pk)}


@app.delete("/api/channels/{channel_pk}")
def delete_channel(channel_pk: int):
    channel = db.get_channel(channel_pk)
    if not channel:
        raise HTTPException(404, "Channel not found")
    db.delete_channel(channel_pk)
    return {"ok": True}


@app.post("/api/channels/{channel_pk}/check")
def check_channel(channel_pk: int):
    channel = db.get_channel(channel_pk)
    if not channel:
        raise HTTPException(404, "Channel not found")
    _services().sync_channel_async(channel_pk, manual=True)
    return {"ok": True, "message": "Channel check started"}


@app.post("/api/channels/check-all")
def check_all_channels():
    count = _services().check_all_channels()
    return {"ok": True, "count": count, "message": f"Checking {count} channel(s)"}


@app.post("/api/import/channels")
def import_channels(payload: ImportChannelsRequest):
    settings = db.get_all_settings()
    added = 0
    skipped = 0
    errors: list[str] = []
    seen: set[str] = set()
    for line in (payload.content or "").splitlines():
        value = line.strip()
        if not value or value.startswith("#"):
            continue
        url = youtube.normalize_channel_url(value)
        if url in seen:
            continue
        seen.add(url)
        if db.find_channel_by_url(url):
            skipped += 1
            continue
        handle = youtube.derive_handle(url)
        name = handle or value
        try:
            db.add_channel(
                url=url,
                name=name,
                handle=handle,
                auto_download=payload.auto_download,
                settings=settings,
                resolve_pending=True,
                next_check_at=(
                    db.iso(datetime.now(timezone.utc).replace(microsecond=0))
                    if payload.auto_download
                    else None
                ),
            )
            added += 1
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{value}: {exc}")
    if added:
        _services().resolve_pending_channels()
    return {
        "ok": True,
        "added": added,
        "skipped": skipped,
        "errors": errors[:20],
        "message": f"Imported {added} channel(s), skipped {skipped}",
    }


@app.post("/api/import/archive")
def import_archive(payload: ImportArchiveRequest):
    settings = db.get_all_settings()
    archive = Path(str(settings.get("archive_path") or config.ARCHIVE_DEFAULT))
    archive.parent.mkdir(parents=True, exist_ok=True)
    existing = archive_ids(str(archive)) if archive.exists() else set()
    to_add: list[str] = []
    for line in (payload.content or "").splitlines():
        value = line.strip()
        if not value or value.startswith("#"):
            continue
        if value.startswith("youtube "):
            vid = value.split()[-1]
            entry = f"youtube {vid}"
        else:
            vid = extract_video_id(value) or value.split()[-1]
            entry = f"youtube {vid}"
        if vid and vid not in existing and entry not in to_add:
            to_add.append(entry)
            existing.add(vid)
    if to_add:
        with archive.open("a", encoding="utf-8") as handle:
            if archive.stat().st_size and not archive.read_text(
                encoding="utf-8", errors="ignore"
            ).endswith("\n"):
                handle.write("\n")
            handle.write("\n".join(to_add) + "\n")
    return {
        "ok": True,
        "added": len(to_add),
        "message": f"Added {len(to_add)} archive entr{'y' if len(to_add) == 1 else 'ies'}",
    }


# ---------------------------------------------------------------------------
# Jobs
# ---------------------------------------------------------------------------


def _decorate_job(job: dict) -> dict:
    job["duration_text"] = (
        youtube.duration_text(job.get("duration")) if "duration" in job else ""
    )
    if job.get("status") == "failed":
        job["error_summary"] = errors.summarize_download_error(job.get("error"))
    return job


@app.get("/api/jobs")
def list_jobs(status: str = "all", limit: int = 300):
    limit = max(1, min(limit, 1000))
    if status == "all":
        jobs = db.list_jobs_queue(limit_finished=limit)
    elif status == "active":
        jobs = db.list_jobs(status="queued,running", limit=100000)
    else:
        jobs = db.list_jobs(status=status, limit=limit)
    jobs = [_decorate_job(dict(job)) for job in jobs]
    return {"jobs": jobs, "counts": db.job_counts()}


@app.post("/api/jobs")
def create_jobs(payload: JobRequest):
    urls = list(payload.urls or [])
    if payload.url:
        urls.insert(0, payload.url)
    settings = db.get_all_settings()
    created = []
    skipped = []
    for raw in urls:
        url = (raw or "").strip()
        if not url:
            continue
        if not re.match(r"^https?://", url, re.I):
            raise HTTPException(400, f"Not a valid URL: {url}")
        if youtube.looks_like_channel_url(url):
            raise HTTPException(
                400,
                "That looks like a channel URL. Add it under Channels instead.",
            )
        video_id = extract_video_id(url)
        if (
            not payload.force
            and video_id
            and (is_video_known(video_id, settings) or db.job_exists_for_video(video_id))
        ):
            skipped.append(url)
            continue
        job_id = _manager().enqueue(
            url=url,
            video_id=video_id,
            job_type="manual-force" if payload.force else "manual",
        )
        created.append(db.get_job(job_id))
    return {
        "ok": True,
        "created": created,
        "skipped": skipped,
        "message": f"Queued {len(created)} download(s)"
        + (f", skipped {len(skipped)} already known" if skipped else ""),
    }


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: int):
    if not _manager().cancel(job_id):
        raise HTTPException(400, "Job cannot be cancelled")
    return {"ok": True}


@app.post("/api/jobs/retry-failed")
def retry_failed_jobs():
    jobs = db.list_jobs(status="failed", limit=1000)
    members_markers = (
        "members-only",
        "members only",
        "join this channel",
        "available to this channel's members",
        "channel's members",
    )
    requeued = 0
    skipped = 0
    seen: set[str] = set()
    for job in jobs:
        key = job.get("video_id") or job.get("url") or f"job-{job['id']}"
        if key in seen:
            continue
        seen.add(key)
        error = (job.get("error") or "").lower()
        if any(marker in error for marker in members_markers):
            db.delete_retry_duplicates(
                job.get("video_id"), job.get("url"), keep_id=job["id"]
            )
            skipped += 1
            continue
        new_id = _manager().retry(job["id"])
        if new_id is None:
            skipped += 1
            continue
        requeued += 1
    message = f"Requeued {requeued} failed download(s)"
    if skipped:
        message += f"; skipped {skipped}"
    return {
        "ok": True,
        "requeued": requeued,
        "skipped": skipped,
        "message": message,
    }


@app.post("/api/jobs/{job_id}/retry")
def retry_job(job_id: int):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    if job["status"] in ("queued", "running"):
        raise HTTPException(400, "Job is already active")
    if job["status"] == "completed":
        raise HTTPException(
            400, "This download already completed; remove it from the archive to download again"
        )
    new_id = _manager().retry(job_id)
    if new_id is None:
        raise HTTPException(400, "Job could not be retried")
    return {"ok": True, "job": _decorate_job(db.get_job(new_id))}


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: int):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    if job["status"] == "running":
        raise HTTPException(400, "Cancel the job before deleting it")
    db.delete_job(job_id)
    return {"ok": True}


@app.post("/api/jobs/clear")
def clear_jobs():
    removed = db.clear_finished_jobs()
    return {"ok": True, "removed": removed}


@app.get("/api/jobs/{job_id}")
def get_job(job_id: int):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    return {"job": _decorate_job(job)}


# ---------------------------------------------------------------------------
# Updates
# ---------------------------------------------------------------------------


@app.get("/api/update/check")
def update_check():
    result = _services().check_for_updates(update_if_available=False)
    return result


@app.post("/api/update/run")
def update_run():
    try:
        result = _services().run_update_now()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, f"Update failed: {exc}") from exc
    return result


# ---------------------------------------------------------------------------
# Media servers
# ---------------------------------------------------------------------------


@app.post("/api/media/test")
def media_test(payload: MediaTestRequest):
    settings = db.get_all_settings()
    verify = (
        payload.verify
        if payload.verify is not None
        else bool(settings.get("media_tls_verify", False))
    )
    try:
        if payload.server == "plex":
            url = payload.url or str(settings.get("plex_url") or "")
            token = payload.token or str(settings.get("plex_token") or "")
            try:
                info = media_servers.plex_test(url, token, verify=verify)
            except Exception as exc:  # noqa: BLE001
                media_health.record_test("plex", error=str(exc))
                raise
            media_health.record_test("plex", info=info)
            return info
        if payload.server == "jellyfin":
            url = payload.url or str(settings.get("jellyfin_url") or "")
            token = payload.token or str(settings.get("jellyfin_api_key") or "")
            try:
                info = media_servers.jellyfin_test(url, token, verify=verify)
            except Exception as exc:  # noqa: BLE001
                media_health.record_test("jellyfin", error=str(exc))
                raise
            media_health.record_test("jellyfin", info=info)
            return info
    except media_servers.MediaServerError as exc:
        raise HTTPException(400, str(exc)) from exc
    raise HTTPException(400, "server must be plex or jellyfin")


@app.post("/api/media/scan")
def media_scan(payload: MediaScanRequest):
    if payload.server not in ("both", "plex", "jellyfin"):
        raise HTTPException(400, "server must be both, plex or jellyfin")
    results = _services().scan_media(payload.server)
    if not results:
        raise HTTPException(400, "No media server is configured")
    return {"ok": any(r.get("ok") for r in results.values()), "results": results}


@app.get("/api/media/overview")
def media_overview():
    settings = db.get_all_settings()
    verify = bool(settings.get("media_tls_verify", False))
    plex_url = str(settings.get("plex_url") or "")
    plex_token = str(settings.get("plex_token") or "")
    plex_selected = [str(x) for x in (settings.get("plex_sections") or [])]
    jf_url = str(settings.get("jellyfin_url") or "")
    jf_key = str(settings.get("jellyfin_api_key") or "")
    jf_selected = [str(x) for x in (settings.get("jellyfin_sections") or [])]

    plex_info = {
        "configured": bool(plex_url and plex_token),
        "url": plex_url,
        "ok": False,
        "error": None,
        "server": None,
        "version": None,
        "sections": [],
        "selected": [],
        "count": None,
    }
    if plex_info["configured"]:
        try:
            info = media_servers.plex_test(plex_url, plex_token, verify=verify)
            sections = info.get("sections") or []
            by_key = {str(section.get("key")): section for section in sections}
            selected = [
                by_key[key] for key in plex_selected if key in by_key
            ] or [
                section
                for section in sections
                if section.get("type") in ("show", "movie")
            ]
            counts = []
            for section in plex_selected:
                count = media_servers.plex_section_count(
                    plex_url, plex_token, section, verify=verify
                )
                if count is not None:
                    counts.append(count)
            plex_info.update(
                {
                    "ok": True,
                    "server": info.get("server"),
                    "version": info.get("version"),
                    "sections": sections,
                    "selected": selected,
                    "count": sum(counts) if counts else None,
                }
            )
        except Exception as exc:  # noqa: BLE001
            plex_info["error"] = str(exc)

    jellyfin_info = {
        "configured": bool(jf_url and jf_key),
        "url": jf_url,
        "ok": False,
        "error": None,
        "server": None,
        "version": None,
        "sections": [],
        "selected": [],
        "count": None,
        "enabled": bool(settings.get("jellyfin_enabled")),
    }
    if jellyfin_info["configured"]:
        try:
            info = media_servers.jellyfin_test(jf_url, jf_key, verify=verify)
            sections = info.get("sections") or []
            by_key = {str(section.get("key")): section for section in sections}
            selected = [
                by_key[key] for key in jf_selected if key in by_key
            ] or [
                section
                for section in sections
                if section.get("type") in ("tvshows", "movies")
            ]
            counts = []
            for section in jf_selected:
                count = media_servers.jellyfin_section_count(
                    jf_url, jf_key, section, verify=verify
                )
                if count is not None:
                    counts.append(count)
            jellyfin_info.update(
                {
                    "ok": True,
                    "server": info.get("server"),
                    "version": info.get("version"),
                    "sections": sections,
                    "selected": selected,
                    "count": sum(counts) if counts else None,
                }
            )
        except Exception as exc:  # noqa: BLE001
            jellyfin_info["error"] = str(exc)

    media_health.record_overview(plex_info, jellyfin_info)
    return {
        "plex": plex_info,
        "jellyfin": jellyfin_info,
        "download_dir": settings.get("download_dir"),
        "disk": _disk_info(str(settings.get("download_dir") or "/")),
        "last_media_scan": settings.get("last_media_scan") or "",
        "last_media_scan_result": settings.get("last_media_scan_result"),
        "server_time": db.iso(),
    }


@app.get("/api/media/naming")
def media_naming_list(
    server: str = "plex",
    filter: str = "needs",
    q: str = "",
    offset: int = 0,
    limit: int = 50,
    refresh: bool = False,
):
    if server not in ("plex", "jellyfin"):
        raise HTTPException(400, "server must be plex or jellyfin")
    settings = db.get_all_settings()
    try:
        return media_naming.get_page(
            server,
            settings,
            filter_mode=filter,
            query=q,
            offset=offset,
            limit=limit,
            force=refresh,
        )
    except media_naming.NamingError as exc:
        raise HTTPException(400, str(exc)) from exc
    except media_servers.MediaServerError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/api/media/naming/apply")
def media_naming_apply(payload: NamingApplyRequest):
    if payload.server not in ("plex", "jellyfin"):
        raise HTTPException(400, "server must be plex or jellyfin")
    settings = db.get_all_settings()
    items = [item.model_dump() for item in payload.items]
    try:
        return media_naming.apply_updates(
            payload.server,
            settings,
            items,
            dry_run=payload.dry_run,
        )
    except media_naming.NamingError as exc:
        raise HTTPException(400, str(exc)) from exc
    except media_servers.MediaServerError as exc:
        raise HTTPException(502, str(exc)) from exc


# ---------------------------------------------------------------------------
# Archive
# ---------------------------------------------------------------------------


@app.get("/api/archive")
def archive_list(
    query: str = "",
    channel: str = "",
    sort: str = "date_desc",
    offset: int = 0,
    limit: int = 50,
    include_ids: bool = False,
):
    archive = _archive()
    try:
        archive.sync()
    except Exception:  # noqa: BLE001
        log.exception("Archive sync failed")
    return archive.list_entries(
        query=query,
        channel=channel,
        sort=sort,
        offset=offset,
        limit=limit,
        include_ids=include_ids,
    )


@app.get("/api/archive/index/status")
def archive_index_status():
    return _archive().indexer.status()


@app.post("/api/archive/index/start")
def archive_index_start(payload: ArchiveIndexStartRequest):
    return _archive().start_index(retry_failed=payload.retry_failed)


@app.post("/api/archive/index/pause")
def archive_index_pause():
    return _archive().indexer.pause()


@app.post("/api/archive/index/resume")
def archive_index_resume():
    return _archive().indexer.resume()


@app.post("/api/archive/remove")
def archive_remove(payload: ArchiveIdsRequest):
    if _manager().active_count() > 0:
        raise HTTPException(
            409,
            "Pause or finish active downloads before modifying the archive.",
        )
    ids = [str(item) for item in payload.ids if item]
    if not ids:
        raise HTTPException(400, "No archive entries selected")
    if len(ids) > 10000:
        raise HTTPException(400, "Too many entries in one request")
    try:
        result = _archive().remove_from_archive(ids)
    except RuntimeError as exc:
        raise HTTPException(500, str(exc)) from exc
    return result


@app.post("/api/archive/redownload")
def archive_redownload(payload: ArchiveIdsRequest):
    ids = [str(item) for item in payload.ids if item]
    if not ids:
        raise HTTPException(400, "No archive entries selected")
    if len(ids) > 5000:
        raise HTTPException(400, "Redownload at most 5,000 entries at a time")
    return _archive().redownload(ids, _manager())


# ---------------------------------------------------------------------------
# Library
# ---------------------------------------------------------------------------


@app.get("/api/library")
def library_list(
    query: str = "",
    channel: str = "",
    sort: str = "recent",
    offset: int = 0,
    limit: int = 60,
    refresh: bool = False,
):
    return library.list_videos(
        query=query,
        channel=channel,
        sort=sort,
        offset=offset,
        limit=limit,
        refresh=refresh,
    )


@app.get("/api/library/identify/status")
def library_identify_status():
    return library.IDENTIFIER.status()


@app.get("/api/video-log")
def video_log(limit: int = 200):
    return {
        "entries": db.video_log_entries(limit),
        "stats": db.video_log_stats(),
    }


@app.post("/api/library/identify/start")
def library_identify_start(payload: LibraryIdentifyStartRequest):
    try:
        return library.IDENTIFIER.start(
            payload.scope, payload.channel, payload.mode
        )
    except library.LibraryError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/library/identify/pause")
def library_identify_pause():
    return library.IDENTIFIER.pause()


@app.post("/api/library/identify/resume")
def library_identify_resume():
    return library.IDENTIFIER.resume()


@app.post("/api/library/identify/stop")
def library_identify_stop():
    return library.IDENTIFIER.stop()


@app.post("/api/library/bulk/redownload")
def library_bulk_redownload(payload: LibraryKeysRequest):
    keys = [str(key) for key in payload.keys if key]
    if not keys:
        raise HTTPException(400, "No videos selected")
    if len(keys) > 1000:
        raise HTTPException(400, "Select at most 1,000 videos at a time")
    return library.bulk_redownload(keys, _manager())


@app.post("/api/library/bulk/delete")
def library_bulk_delete(payload: LibraryBulkDeleteRequest):
    keys = [str(key) for key in payload.keys if key]
    if not keys:
        raise HTTPException(400, "No videos selected")
    if len(keys) > 1000:
        raise HTTPException(400, "Delete at most 1,000 videos at a time")
    return library.bulk_delete(
        keys,
        remove_from_archive=payload.remove_from_archive,
        archive=_archive(),
    )


@app.get("/api/library/{key}")
def library_item(key: str):
    try:
        return {"item": library.get_item(key)}
    except library.LibraryError as exc:
        raise HTTPException(404, str(exc)) from exc


@app.get("/api/library/{key}/thumbnail")
def library_thumbnail(key: str):
    try:
        path = library.thumbnail_path(key)
    except library.LibraryError as exc:
        raise HTTPException(404, str(exc)) from exc
    return FileResponse(path)


@app.get("/api/library/{key}/stream")
def library_stream(key: str):
    try:
        path = library.media_path(key)
    except library.LibraryError as exc:
        raise HTTPException(404, str(exc)) from exc
    media_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return FileResponse(path, media_type=media_type)


@app.patch("/api/library/{key}")
def library_rename(key: str, payload: LibraryRenameRequest):
    try:
        item = library.rename_video(
            key,
            title=payload.title,
            filename=payload.filename,
            rename_thumbnail=payload.rename_thumbnail,
        )
    except library.LibraryError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "item": item}


@app.delete("/api/library/{key}")
def library_delete(key: str, remove_from_archive: bool = False):
    try:
        result = library.delete_video(
            key,
            remove_from_archive=remove_from_archive,
            archive=_archive(),
        )
    except library.LibraryError as exc:
        raise HTTPException(400, str(exc)) from exc
    return result


@app.post("/api/library/{key}/redownload")
def library_redownload(key: str):
    try:
        item = library.get_item(key)
    except library.LibraryError as exc:
        raise HTTPException(404, str(exc)) from exc
    if not item.get("video_id"):
        raise HTTPException(
            400, "This file has no YouTube video ID, so it cannot be re-downloaded"
        )
    manager = _manager()
    if db.job_exists_for_video(item["video_id"]):
        return {"ok": True, "queued": False, "message": "Already in the download queue"}
    job_id = manager.enqueue(
        url=item["url"],
        video_id=item["video_id"],
        title=item["title"],
        channel_name=item["channel_name"],
        thumbnail=item.get("thumbnail"),
        job_type="manual-force",
    )
    return {"ok": True, "queued": True, "job_id": job_id}


@app.post("/api/library/{key}/identify")
def library_identify_item(key: str):
    try:
        item = library.identify_item(key)
    except library.LibraryError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        "ok": True,
        "matched": bool(item.get("video_id")),
        "item": item,
        "recommendations": item.get("recommendations") or [],
    }


@app.post("/api/library/metadata/update")
def library_metadata_update(payload: LibraryMetadataUpdateRequest):
    if payload.scope not in ("all", "channel"):
        raise HTTPException(400, "scope must be all or channel")
    if payload.scope == "channel" and not (payload.channel or "").strip():
        raise HTTPException(400, "channel is required when scope is channel")
    candidates = library.metadata_candidates(payload.scope, payload.channel)
    if payload.dry_run:
        return {
            "ok": True,
            "candidates": len(candidates),
            "queued": 0,
            "already_queued": 0,
            "dry_run": True,
        }
    queued = 0
    already_queued = 0
    for item in candidates:
        result = _manager().enqueue_metadata(item)
        if result.get("created"):
            queued += 1
        elif result.get("id"):
            already_queued += 1
    return {
        "ok": True,
        "candidates": len(candidates),
        "queued": queued,
        "already_queued": already_queued,
    }


@app.post("/api/library/{key}/video-id")
def library_set_video_id(key: str, payload: LibraryVideoIdRequest):
    try:
        item = library.set_video_id(key, payload.video_id)
    except library.LibraryError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "item": item}


@app.post("/api/library/{key}/unmatch")
def library_unmatch_id(key: str):
    try:
        item = library.unmatch_video(key)
    except library.LibraryError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "item": item}


@app.post("/api/library/{key}/no-id")
def library_mark_no_id(key: str):
    try:
        item = library.mark_video_no_id(key)
    except library.LibraryError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "item": item}


# ---------------------------------------------------------------------------
# Template preview
# ---------------------------------------------------------------------------

_SAMPLE = {
    "channel": "Example Channel",
    "uploader": "Example Channel",
    "title": "This Is An Example Video Title",
    "upload_date": "20260115",
    "release_date": "20260115",
    "id": "dQw4w9WgXcQ",
    "ext": "mp4",
    "duration": 754,
    "resolution": "1920x1080",
    "height": 1080,
    "width": 1920,
    "fps": 30,
    "view_count": 1234567,
    "video_id": "dQw4w9WgXcQ",
}


def _render_template(template: str, sample: dict) -> tuple[str, list[str]]:
    warnings: list[str] = []
    base_date = None
    try:
        base_date = datetime.strptime(sample["upload_date"], "%Y%m%d")
    except (KeyError, ValueError):
        pass

    def replace(match: re.Match) -> str:
        expression = match.group(1)
        spec = match.group(2) or ""
        field_name = expression
        date_format = None
        if ">" in expression:
            field_name, date_format = expression.split(">", 1)
        if field_name not in sample:
            warnings.append(field_name)
            return match.group(0)
        value = sample[field_name]
        if date_format:
            if base_date is None:
                warnings.append(field_name)
                return match.group(0)
            value = base_date.strftime(date_format)
        try:
            if spec.endswith("s") and not isinstance(value, str):
                value = str(value)
            if spec:
                value = format(value, spec)
        except (ValueError, TypeError):
            value = str(value)
        return str(value)

    rendered = re.sub(r"%\(([^)]*)\)([-+ #0-9.]*[a-zA-Z])", replace, template)
    return rendered, sorted(set(warnings))


@app.post("/api/template/preview")
def template_preview(payload: PreviewRequest):
    template = (payload.template or "").strip()
    if not template:
        raise HTTPException(400, "Template is required")
    rendered, warnings = _render_template(template, _SAMPLE)
    return {"rendered": rendered, "warnings": warnings, "sample": _SAMPLE}


# ---------------------------------------------------------------------------
# Static front-end
# ---------------------------------------------------------------------------


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/first-time-set-up-wizard")
def first_run_wizard():
    return FileResponse(STATIC_DIR / "index.html")


@app.exception_handler(Exception)
async def unhandled_exception(request: Request, exc: Exception):
    log.exception("Unhandled error on %s", request.url.path)
    if request.url.path.startswith("/api/"):
        return JSONResponse(status_code=500, content={"detail": str(exc)})
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})
