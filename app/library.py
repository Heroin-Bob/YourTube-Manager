"""Library browsing and safe file operations for downloaded videos."""

from __future__ import annotations

import logging
import json
import mimetypes
import os
import re
import subprocess
import threading
import time
import unicodedata
from datetime import datetime, timezone
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import urlparse

import httpx

from . import db, media_naming, video_metadata, youtube
from .archive_manager import duration_text
from .config import CONFIG_DIR, USER_AGENT

log = logging.getLogger(__name__)

MEDIA_EXTENSIONS = (
    ".mp4",
    ".mkv",
    ".webm",
    ".avi",
    ".mov",
    ".m4v",
    ".flv",
)
THUMBNAIL_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")
SKIP_DIRECTORIES = {"plex versions", "plex versions 2", "@eadir", "#recycle"}

_UPLOAD_DATE = "COALESCE(NULLIF(a.upload_date, ''), NULLIF(lf.upload_date, ''))"
NO_ID_PLACEHOLDER = "no ID"
_MISSING_INFO_SQL = (
    "(COALESCE(lf.id_status, '') != 'no_id' AND ("
    "lf.video_id IS NULL OR lf.video_id = '' OR lf.video_id = 'no ID' OR NOT EXISTS ("
    "SELECT 1 FROM video_log vl WHERE vl.video_id = lf.video_id "
    "AND vl.title IS NOT NULL AND vl.title != '' "
    "AND vl.upload_date IS NOT NULL AND vl.upload_date != '')))"
)

SORT_MAP = {
    "recent": (
        f"({_UPLOAD_DATE} IS NULL), {_UPLOAD_DATE} DESC, "
        "lf.added_at DESC, lf.id"
    ),
    "recent_asc": (
        f"({_UPLOAD_DATE} IS NULL), {_UPLOAD_DATE} ASC, "
        "lf.added_at ASC, lf.id"
    ),
    "title": "title COLLATE NOCASE ASC, lf.id",
    "title_desc": "title COLLATE NOCASE DESC, lf.id",
    "channel": "channel_name COLLATE NOCASE ASC, title COLLATE NOCASE ASC",
    "channel_desc": "channel_name COLLATE NOCASE DESC, title COLLATE NOCASE ASC",
    "upload": f"({_UPLOAD_DATE} IS NULL), {_UPLOAD_DATE} DESC, lf.id",
    "upload_asc": f"({_UPLOAD_DATE} IS NULL), {_UPLOAD_DATE} ASC, lf.id",
    "missing": "lf.added_at DESC, lf.id",
}

_BASE_SELECT = """
SELECT
    lf.id AS file_id,
    lf.path AS filepath,
    lf.video_id AS video_id,
    COALESCE(NULLIF(a.title, ''), NULLIF(lf.title, ''), lf.path) AS title,
    COALESCE(NULLIF(a.channel_name, ''), NULLIF(lf.channel_name, ''), 'Unknown creator')
        AS channel_name,
    COALESCE(NULLIF(a.upload_date, ''), NULLIF(lf.upload_date, '')) AS upload_date,
    a.duration AS youtube_duration,
    lf.file_duration,
    a.view_count,
    a.thumbnail AS remote_thumbnail,
    lf.thumbnail_path,
    lf.embedded_thumbnail_path,
    lf.embedded_thumbnail_checked,
    lf.size,
    lf.added_at,
    lf.missing,
    lf.id_status,
    lf.id_checked_at,
    lf.id_confidence,
    lf.id_error,
    COALESCE(v.url, CASE WHEN lf.video_id IS NOT NULL
        AND lf.video_id != '' AND lf.video_id != 'no ID'
        THEN 'https://www.youtube.com/watch?v=' || lf.video_id ELSE '' END) AS url
FROM library_files lf
LEFT JOIN videos v ON v.video_id = lf.video_id
LEFT JOIN archive_videos a ON a.video_id = lf.video_id
"""


class LibraryError(RuntimeError):
    pass


def _settings_root() -> Path:
    settings = db.get_all_settings()
    return Path(str(settings.get("download_dir") or "/downloads")).expanduser().resolve()


def _checked_path(path: str | Path, root: Path) -> Path:
    candidate = Path(str(path)).expanduser()
    try:
        resolved = candidate.resolve(strict=False)
    except OSError:
        resolved = candidate
    if resolved != root and not resolved.is_relative_to(root):
        raise LibraryError("That file is outside the download directory")
    return resolved


def _iso_from_timestamp(value: float) -> str:
    return datetime.fromtimestamp(value, timezone.utc).isoformat(timespec="seconds")


def _parse_filename(stem: str, channel: str) -> tuple[str, str | None]:
    """Return (title, upload_date) from the usual naming template."""
    text = stem
    prefix = f"{channel} - "
    if channel and text.startswith(prefix):
        text = text[len(prefix) :]
    match = re.match(
        r"^(?:.*? - )?S(\d{2,4})E(\d{2,8}) - (.+)$", text, re.IGNORECASE
    )
    if match:
        season, episode, title = match.groups()
        upload_date = None
        if len(episode) == 8 and episode[:2] in ("19", "20"):
            upload_date = episode
        elif len(season) == 4 and len(episode) == 4:
            upload_date = season + episode
        return title.strip() or stem, upload_date
    return text.strip() or stem, None


def probe_media_info(path: str | Path) -> dict:
    """Read runtime and attached-picture stream from the media file."""
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration:stream=index,codec_type:stream_disposition=attached_pic",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if result.returncode != 0:
            return {}
        data = json.loads(result.stdout or "{}")
        duration = None
        try:
            value = float((data.get("format") or {}).get("duration"))
            duration = int(round(value)) if value > 0 else None
        except (TypeError, ValueError):
            duration = None
        attached = None
        for stream in data.get("streams") or []:
            disposition = stream.get("disposition") or {}
            if (
                stream.get("codec_type") == "video"
                and disposition.get("attached_pic")
            ):
                attached = stream.get("index")
                break
        return {"duration": duration, "attached_pic": attached}
    except (OSError, ValueError, subprocess.TimeoutExpired, json.JSONDecodeError):
        return {}


def probe_duration(path: str | Path) -> int | None:
    return probe_media_info(path).get("duration")


def _thumbnail_cache_dir() -> Path:
    directory = CONFIG_DIR / "library_thumbs"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def _extract_embedded_thumbnail(
    path: str | Path, file_id: int, stream_index: int
) -> str | None:
    media = Path(path)
    try:
        stat = media.stat()
    except OSError:
        return None
    target = _thumbnail_cache_dir() / f"{file_id}-{stat.st_mtime_ns}.jpg"
    if target.exists() and target.stat().st_size > 0:
        return str(target)
    try:
        result = subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(media),
                "-map",
                f"0:{stream_index}",
                "-frames:v",
                "1",
                "-c:v",
                "mjpeg",
                "-f",
                "image2pipe",
                "pipe:1",
            ],
            capture_output=True,
            timeout=60,
        )
        if result.returncode != 0 or not result.stdout:
            return None
        temp = target.with_suffix(".tmp")
        temp.write_bytes(result.stdout)
        temp.replace(target)
    except (OSError, subprocess.TimeoutExpired):
        return None
    previous = db.query_one(
        "SELECT embedded_thumbnail_path FROM library_files WHERE id = ?",
        (file_id,),
    )
    if previous and previous["embedded_thumbnail_path"]:
        old = Path(previous["embedded_thumbnail_path"])
        if old != target and old.exists():
            try:
                old.unlink()
            except OSError:
                pass
    for stale in target.parent.glob(f"{file_id}-*.jpg"):
        if stale != target:
            try:
                stale.unlink()
            except OSError:
                pass
    db.execute(
        "UPDATE library_files SET embedded_thumbnail_path = ?, "
        "embedded_thumbnail_checked = 1 WHERE id = ?",
        (str(target), file_id),
    )
    return str(target)


def probe_and_cache_thumbnail(
    path: str | Path, file_id: int | None = None
) -> int | None:
    """Return runtime and cache an embedded thumbnail when appropriate."""
    info = probe_media_info(path)
    duration = info.get("duration")
    if file_id and info.get("attached_pic") is None:
        db.execute(
            "UPDATE library_files SET embedded_thumbnail_checked = 1 "
            "WHERE id = ?",
            (file_id,),
        )
    elif file_id and info.get("attached_pic") is not None:
        media = Path(path)
        external = next(
            (
                media.with_suffix(ext)
                for ext in THUMBNAIL_EXTENSIONS
                if media.with_suffix(ext).exists()
            ),
            None,
        )
        if external is None:
            row = db.query_one(
                "SELECT embedded_thumbnail_path FROM library_files WHERE id = ?",
                (file_id,),
            )
            cached = row["embedded_thumbnail_path"] if row else None
            if not cached or not Path(cached).exists():
                _extract_embedded_thumbnail(path, file_id, info["attached_pic"])
    return duration


def cache_embedded_thumbnail(path: str | Path) -> str | None:
    """Cache an embedded thumbnail even when a sidecar thumbnail exists."""
    media = Path(path)
    row = db.query_one(
        "SELECT id FROM library_files WHERE path = ?", (str(media),)
    )
    if not row:
        return None
    info = probe_media_info(media)
    attached = info.get("attached_pic")
    if attached is None:
        return None
    return _extract_embedded_thumbnail(media, row["id"], attached)


def _scan_entry(
    path: Path,
    root: Path,
    thumb: str | None,
    video_id: str | None,
    file_duration: int | None = None,
) -> tuple:
    try:
        stat = path.stat()
    except OSError:
        stat = None
    size = stat.st_size if stat else 0
    mtime_ns = stat.st_mtime_ns if stat else 0
    added_at = _iso_from_timestamp(stat.st_mtime if stat else time.time())
    try:
        relative = path.relative_to(root)
    except ValueError:
        relative = path
    parts = relative.parts
    channel = parts[0] if len(parts) > 1 else "Unknown creator"
    title, upload_date = _parse_filename(path.stem, channel)
    return (
        str(path),
        video_id,
        title,
        channel,
        upload_date,
        size,
        mtime_ns,
        added_at,
        thumb,
        db.iso(),
        file_duration,
    )


def sync(force: bool = False) -> None:
    """Scan the download directory and update the filesystem library cache.

    Browsing uses the cached index. A full rescan happens on explicit Refresh,
    or the first time the library is opened. New app downloads are indexed
    immediately without rescanning the whole folder.
    """
    has_rows = db.query_one("SELECT 1 FROM library_files LIMIT 1") is not None
    if not force and has_rows:
        return
    root = _settings_root()
    if not root.exists():
        return

    media: list[Path] = []
    thumbnails: dict[str, str] = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [
            name
            for name in dirnames
            if not name.startswith(".") and name.lower() not in SKIP_DIRECTORIES
        ]
        for name in filenames:
            lower = name.lower()
            full = Path(dirpath) / name
            if lower.endswith(MEDIA_EXTENSIONS):
                media.append(full)
            elif lower.endswith(THUMBNAIL_EXTENSIONS):
                key = str(Path(dirpath) / name).rsplit(".", 1)[0].lower()
                # Prefer JPG/PNG over WebP when several thumbnails exist.
                thumbs = thumbnails.get(key)
                if not thumbs or (thumbs.lower().endswith(".webp") and not lower.endswith(".webp")):
                    thumbnails[key] = str(full)

    video_by_path = {
        str(row["filepath"]): row["video_id"]
        for row in db.query(
            "SELECT video_id, filepath FROM videos "
            "WHERE filepath IS NOT NULL AND filepath != ''"
        )
    }
    rows = []
    seen = []
    for path in media:
        text = str(path)
        seen.append(text)
        thumb = thumbnails.get(text.rsplit(".", 1)[0].lower())
        rows.append(
            _scan_entry(
                path,
                root,
                thumb,
                video_by_path.get(text),
            )
        )
    db.replace_library_files(rows, seen)
    db.set_meta(
        {
            "library_scan_epoch": time.time(),
            "library_scan_at": db.iso(),
            "library_scan_count": len(rows),
        }
    )
    log.info("Indexed %s media files in the download library", len(rows))
    DURATION_PROBER.start()


def index_file(filepath: str | Path) -> None:
    """Add or update a single completed download in the library cache."""
    if not filepath:
        return
    root = _settings_root()
    path = _checked_path(filepath, root)
    if not path.exists() or path.suffix.lower() not in MEDIA_EXTENSIONS:
        return
    thumb = None
    for extension in THUMBNAIL_EXTENSIONS:
        candidate = path.with_suffix(extension)
        if candidate.exists():
            thumb = str(candidate)
            break
    row = db.query_one(
        "SELECT video_id FROM videos WHERE filepath = ?", (str(path),)
    )
    video_id = row["video_id"] if row else None
    db.upsert_library_file(_scan_entry(path, root, thumb, video_id, None))
    file_row = db.query_one(
        "SELECT id FROM library_files WHERE path = ?", (str(path),)
    )
    if file_row:
        duration = probe_and_cache_thumbnail(path, file_row["id"])
        if duration:
            db.execute(
                "UPDATE library_files SET file_duration = ? WHERE id = ?",
                (duration, file_row["id"]),
            )


def _key_for(file_id: int, video_id: str | None) -> str:
    return f"file-{file_id}"


def _item(row, root: Path) -> dict:
    path = Path(row["filepath"])
    exists = not row["missing"] and path.exists()
    key = _key_for(row["file_id"], row["video_id"])
    external_thumb = bool(row["thumbnail_path"]) and Path(
        row["thumbnail_path"]
    ).exists()
    embedded_thumb = bool(row["embedded_thumbnail_path"]) and Path(
        row["embedded_thumbnail_path"]
    ).exists()
    local_thumb = external_thumb or embedded_thumb
    checked = bool(row["embedded_thumbnail_checked"])
    remote = row["remote_thumbnail"] or ""
    if external_thumb or embedded_thumb or not checked:
        thumbnail_url = f"/api/library/{key}/thumbnail"
    else:
        thumbnail_url = ""
    video_id = row["video_id"]
    id_status = row["id_status"] or ("identified" if video_id else "unidentified")
    if video_id and id_status == "unidentified":
        id_status = "identified"
    if id_status == "no_id" or video_id == NO_ID_PLACEHOLDER:
        id_status = "no_id"
        video_id = None
    return {
        "key": key,
        "video_id": video_id,
        "id_label": "no ID" if id_status == "no_id" else (video_id or "local file"),
        "id_status": id_status,
        "id_checked_at": row["id_checked_at"],
        "id_confidence": row["id_confidence"],
        "id_error": row["id_error"],
        "title": row["title"],
        "channel_name": row["channel_name"],
        "upload_date": row["upload_date"],
        "duration": row["file_duration"],
        "duration_text": duration_text(row["file_duration"]),
        "youtube_duration": row["youtube_duration"],
        "view_count": row["view_count"],
        "thumbnail": remote,
        "thumbnail_url": thumbnail_url,
        "filepath": str(path),
        "filename": path.name,
        "size": row["size"] or 0,
        "added_at": row["added_at"],
        "url": row["url"] or "",
        "exists": exists,
        "local_thumbnail": local_thumb,
        "embedded_thumbnail": embedded_thumb,
    }


def stats() -> dict:
    row = db.query_one(
        """
        SELECT
            COUNT(*) AS videos,
            COUNT(DISTINCT COALESCE(NULLIF(a.channel_name, ''), NULLIF(lf.channel_name, ''), 'Unknown creator')) AS channels,
            COALESCE(SUM(lf.size), 0) AS total_size,
            SUM(CASE WHEN lf.missing = 1 THEN 1 ELSE 0 END) AS missing,
            SUM(CASE WHEN (lf.video_id IS NULL OR lf.video_id = '' OR lf.video_id = 'no ID')
                     AND COALESCE(lf.id_status, '') != 'no_id' THEN 1 ELSE 0 END) AS unidentified,
            SUM(CASE WHEN COALESCE(lf.id_status, '') = 'no_id' THEN 1 ELSE 0 END) AS no_id
        FROM library_files lf
        LEFT JOIN archive_videos a ON a.video_id = lf.video_id
        """
    )
    log_row = db.query_one(
        """
        SELECT COUNT(*) AS logged,
               SUM(CASE WHEN upload_date IS NOT NULL AND upload_date != ''
                        THEN 1 ELSE 0 END) AS dated
        FROM video_log
        """
    )
    need_row = db.query_one(
        f"SELECT COUNT(*) AS n FROM library_files lf WHERE {_MISSING_INFO_SQL}"
    )
    return {
        "videos": row["videos"] if row else 0,
        "channels": row["channels"] if row else 0,
        "total_size": row["total_size"] if row else 0,
        "missing": row["missing"] if row else 0,
        "unidentified": row["unidentified"] if row else 0,
        "no_id": row["no_id"] if row else 0,
        "logged": log_row["logged"] if log_row else 0,
        "dated": log_row["dated"] if log_row else 0,
        "need_info": need_row["n"] if need_row else 0,
        "last_scan": db.get_meta("library_scan_at", ""),
    }


def channels() -> list[dict]:
    rows = db.query(
        """
        SELECT
            COALESCE(NULLIF(a.channel_name, ''), NULLIF(lf.channel_name, ''),
                     'Unknown creator') AS name,
            COUNT(*) AS count,
            COALESCE(SUM(lf.size), 0) AS total_size,
            MAX(COALESCE(NULLIF(a.upload_date, ''), NULLIF(lf.upload_date, '')))
                AS latest_upload,
            MAX(lf.added_at) AS latest_added
        FROM library_files lf
        LEFT JOIN archive_videos a ON a.video_id = lf.video_id
        GROUP BY name
        ORDER BY name COLLATE NOCASE
        """
    )
    thumbnail_rows = db.query(
        """
        SELECT * FROM (
            SELECT
                lf.id AS file_id,
                lf.thumbnail_path,
                lf.embedded_thumbnail_path,
                lf.embedded_thumbnail_checked,
                COALESCE(NULLIF(a.channel_name, ''), NULLIF(lf.channel_name, ''),
                         'Unknown creator') AS name,
                ROW_NUMBER() OVER (
                    PARTITION BY COALESCE(NULLIF(a.channel_name, ''),
                                          NULLIF(lf.channel_name, ''),
                                          'Unknown creator')
                    ORDER BY lf.added_at DESC, lf.id DESC
                ) AS rank
            FROM library_files lf
            LEFT JOIN archive_videos a ON a.video_id = lf.video_id
        ) WHERE rank = 1
        """
    )
    thumbnails: dict[str, str] = {}
    for row in thumbnail_rows:
        key = f"file-{row['file_id']}"
        has_external = bool(row["thumbnail_path"])
        has_embedded = bool(row["embedded_thumbnail_path"])
        thumbnails[row["name"]] = (
            f"/api/library/{key}/thumbnail"
            if has_external or has_embedded or not row["embedded_thumbnail_checked"]
            else ""
        )
    avatars = db.library_channel_avatar_map()
    return [
        {
            "name": row["name"],
            "count": row["count"],
            "total_size": row["total_size"],
            "latest_upload": row["latest_upload"] or "",
            "latest_added": row["latest_added"] or "",
            "thumbnail": avatars.get(row["name"]) or thumbnails.get(row["name"], ""),
        }
        for row in rows
    ]
def list_videos(
    *,
    query: str = "",
    channel: str = "",
    sort: str = "recent",
    offset: int = 0,
    limit: int = 60,
    refresh: bool = False,
) -> dict:
    sync(force=refresh)
    where = []
    params: list = []
    query = (query or "").strip()
    channel = (channel or "").strip()
    if query:
        like = f"%{query}%"
        where.append(
            "("
            "COALESCE(NULLIF(a.title, ''), NULLIF(lf.title, ''), lf.path) LIKE ? OR "
            "COALESCE(NULLIF(a.channel_name, ''), NULLIF(lf.channel_name, '')) LIKE ? OR "
            "lf.video_id LIKE ? OR "
            "lf.path LIKE ?"
            ")"
        )
        params.extend([like, like, like, like])
    if channel:
        where.append(
            "COALESCE(NULLIF(a.channel_name, ''), NULLIF(lf.channel_name, '')) = ?"
        )
        params.append(channel)
    if sort == "missing":
        where.append(_MISSING_INFO_SQL)
    clause = f" AND {' AND '.join(where)}" if where else ""
    order = SORT_MAP.get(sort, SORT_MAP["recent"])
    offset = max(0, int(offset or 0))
    limit = max(1, min(int(limit or 60), 250))
    total_row = db.query_one(
        "SELECT COUNT(*) AS n FROM library_files lf "
        "LEFT JOIN archive_videos a ON a.video_id = lf.video_id "
        "WHERE 1=1" + clause,
        params,
    )
    rows = db.query(
        _BASE_SELECT + " WHERE 1=1" + clause + f" ORDER BY {order} LIMIT ? OFFSET ?",
        (*params, limit, offset),
    )
    root = _settings_root()
    return {
        "items": [_item(row, root) for row in rows],
        "matched": total_row["n"] if total_row else 0,
        "offset": offset,
        "limit": limit,
        "sort": sort,
        "query": query,
        "channel": channel,
        "channels": channels(),
        "stats": stats(),
    }


def _norm_text(value: str | None) -> str:
    text = unicodedata.normalize("NFKD", value or "")
    text = text.encode("ascii", "ignore").decode("ascii")
    text = text.replace("⧸", "/").replace("｜", "|")
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _strip_channel(text: str, channel: str) -> str:
    if not channel:
        return text
    if text == channel:
        return ""
    if text.startswith(channel + " "):
        text = text[len(channel) + 1 :]
    if text.endswith(" " + channel):
        text = text[: -(len(channel) + 1)]
    return text


def _match_title(title: str | None, channel: str | None) -> str:
    return _strip_channel(_norm_text(title), _norm_text(channel))


def _title_similarity(left: str, right: str) -> float:
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    ratio = SequenceMatcher(None, left, right).ratio()
    left_tokens = set(left.split())
    right_tokens = set(right.split())
    union = left_tokens | right_tokens
    jaccard = len(left_tokens & right_tokens) / len(union) if union else 0.0
    return max(ratio, jaccard * 0.98)


def _channel_similarity(left: str | None, right: str | None) -> float:
    a = _norm_text(left)
    b = _norm_text(right)
    if not a or not b:
        return 0.5
    if a == b:
        return 1.0
    if a in b or b in a:
        return 0.94
    return SequenceMatcher(None, a, b).ratio()


def extract_video_id(value: str | None) -> str:
    text = str(value or "").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", text):
        return text
    match = re.search(
        r"(?:v=|youtu\.be/|shorts/|embed/|live/)([A-Za-z0-9_-]{11})", text
    )
    if match:
        return match.group(1)
    raise LibraryError("Enter a valid YouTube video ID or URL")


def ensure_channel_avatar(
    channel_name: str,
    channel_id: str | None = None,
    cookies_path: str | None = None,
) -> str | None:
    """Fetch and cache a channel profile image once per channel."""
    name = (channel_name or "").strip()
    if not name:
        return None
    existing = db.library_channel_avatar(name)
    if existing and existing.get("thumbnail"):
        return existing["thumbnail"]

    row = db.query_one(
        "SELECT channel_id, thumbnail FROM channels "
        "WHERE name = ? AND thumbnail IS NOT NULL AND thumbnail != '' LIMIT 1",
        (name,),
    )
    if row:
        db.set_library_channel_avatar(
            name, channel_id or row["channel_id"], row["thumbnail"]
        )
        return row["thumbnail"]

    if not channel_id:
        row = db.query_one(
            "SELECT channel_id FROM archive_videos "
            "WHERE channel_name = ? AND channel_id IS NOT NULL "
            "AND channel_id != '' LIMIT 1",
            (name,),
        )
        if row:
            channel_id = row["channel_id"]
    if not channel_id:
        return None
    thumbnail = youtube.fetch_channel_avatar(channel_id, cookies_path)
    if thumbnail:
        db.set_library_channel_avatar(name, channel_id, thumbnail)
    return thumbnail


def _apply_identification(
    file_id: int,
    video_id: str,
    *,
    title: str | None,
    channel_name: str | None,
    upload_date: str | None,
    duration: int | None,
    view_count: int | None,
    thumbnail: str | None,
    filepath: str,
    status: str,
    confidence: float | None,
    error: str | None = None,
    channel_id: str | None = None,
    cookies_path: str | None = None,
) -> None:
    db.execute(
        """
        UPDATE library_files SET
            video_id = ?,
            id_status = ?,
            id_checked_at = ?,
            id_confidence = ?,
            id_error = ?,
            title = COALESCE(?, title),
            channel_name = COALESCE(?, channel_name),
            upload_date = COALESCE(?, upload_date)
        WHERE id = ?
        """,
        (
            video_id,
            status,
            db.iso(),
            confidence,
            error,
            title,
            channel_name,
            upload_date,
            file_id,
        ),
    )
    file_duration = (
        probe_and_cache_thumbnail(filepath, file_id) if filepath else None
    )
    if file_duration:
        db.execute(
            "UPDATE library_files SET file_duration = COALESCE(?, file_duration) "
            "WHERE id = ?",
            (file_duration, file_id),
        )
    if title or channel_name or duration or thumbnail:
        db.cache_video_metadata(
            video_id=video_id,
            title=title,
            channel_name=channel_name,
            upload_date=upload_date,
            duration=duration,
            view_count=view_count,
            thumbnail=thumbnail,
            filepath=filepath,
        )
    db.record_video(
        video_id=video_id,
        channel_pk=None,
        title=title,
        channel_name=channel_name,
        upload_date=upload_date,
        url=f"https://www.youtube.com/watch?v={video_id}",
        filepath=filepath,
        status="downloaded",
    )
    db.upsert_video_log(
        video_id,
        title=title,
        upload_date=upload_date,
        channel_name=channel_name,
        source=status,
    )
    ensure_channel_avatar(channel_name or "", channel_id, cookies_path)


def _mark_not_found(file_id: int, reason: str, confidence: float | None = None) -> None:
    db.execute(
        "UPDATE library_files SET id_status = 'not_found', id_checked_at = ?, "
        "id_confidence = ?, id_error = ? WHERE id = ?",
        (db.iso(), confidence, reason[:500], file_id),
    )


_METADATA_QUEUE_HOOK = None


def set_metadata_queue_hook(hook) -> None:
    """Allow matched IDs to feed the queued metadata-update workflow."""
    global _METADATA_QUEUE_HOOK
    _METADATA_QUEUE_HOOK = hook


def _queue_metadata_update(file_id: int, video_id: str | None) -> None:
    hook = _METADATA_QUEUE_HOOK
    if not hook or not video_id:
        return
    try:
        item = get_item(_key_for(file_id, video_id))
        hook(item)
    except Exception:  # noqa: BLE001
        log.exception("Could not queue metadata update for %s", video_id)


def _candidate_match(
    title: str, channel: str, candidates: list[dict]
) -> tuple[dict | None, float, str]:
    wanted_title = _match_title(title, channel)
    best = None
    best_score = 0.0
    max_score = 0.0
    best_reason = "No candidates returned by YouTube"
    for candidate in candidates:
        candidate_channel = candidate.get("channel_name") or ""
        candidate_title = _match_title(candidate.get("title"), candidate_channel)
        title_score = _title_similarity(wanted_title, candidate_title)
        channel_score = _channel_similarity(channel, candidate_channel)
        score = 0.72 * title_score + 0.28 * channel_score
        max_score = max(max_score, score)
        accepted = (
            (title_score >= 0.86 and channel_score >= 0.60 and score >= 0.82)
            or (title_score >= 0.97 and channel_score >= 0.35)
            or (title_score >= 0.99 and channel_score >= 0.20)
            or (
                (not channel or _norm_text(channel) in ("", "unknown creator"))
                and title_score >= 0.95
            )
        )
        if accepted and score > best_score:
            best = candidate
            best_score = score
        if not accepted and title_score < 0.70:
            best_reason = "Best result did not have a similar title"
        elif not accepted:
            best_reason = "Best result did not match the channel closely enough"
    if not best and max_score:
        best_reason = (
            f"Best candidate confidence was only {round(max_score * 100)}%"
        )
    return best, best_score, best_reason


def _fetch_full_metadata(
    video_id: str,
    cookies: dict,
    context: tuple[str | None, str | None] | None = None,
) -> dict:
    if not video_id:
        return {}
    try:
        context = context or video_metadata.get_context(cookies)
        return video_metadata.fetch_metadata(video_id, cookies, context)
    except Exception:  # noqa: BLE001
        return {}


def _refresh_row_metadata(
    row,
    cookies: dict,
    context,
    cookies_path: str | None = None,
    meta: dict | None = None,
) -> str:
    """Fetch title/upload date for an already identified file and log it."""
    video_id = row["video_id"]
    meta = meta or _fetch_full_metadata(video_id, cookies, context)
    title = meta.get("title") or row["title"]
    channel_name = meta.get("channel_name") or row["channel_name"]
    upload_date = meta.get("upload_date") or row["upload_date"]
    db.execute(
        "UPDATE library_files SET "
        "title = COALESCE(?, title), channel_name = COALESCE(?, channel_name), "
        "upload_date = COALESCE(?, upload_date) WHERE id = ?",
        (meta.get("title"), meta.get("channel_name"), meta.get("upload_date"),
         row["file_id"]),
    )
    file_duration = probe_and_cache_thumbnail(
        row["filepath"], row["file_id"]
    )
    if file_duration:
        db.execute(
            "UPDATE library_files SET file_duration = ? WHERE id = ?",
            (file_duration, row["file_id"]),
        )
    if meta.get("title") or meta.get("upload_date") or meta.get("duration"):
        db.cache_video_metadata(
            video_id=video_id,
            title=meta.get("title"),
            channel_id=meta.get("channel_id"),
            channel_name=meta.get("channel_name"),
            upload_date=meta.get("upload_date"),
            duration=meta.get("duration"),
            view_count=meta.get("view_count"),
            thumbnail=meta.get("thumbnail"),
            filepath=row["filepath"],
        )
    db.upsert_video_log(
        video_id,
        title=title,
        upload_date=upload_date,
        channel_name=channel_name,
        source="metadata",
    )
    ensure_channel_avatar(
        channel_name or "", meta.get("channel_id"), cookies_path
    )
    if title and upload_date:
        return "logged"
    return "partial"


def _download_metadata_thumbnail(
    media: Path, meta: dict, video_id: str, settings: dict
) -> tuple[Path | None, str | None]:
    """Download a remote YouTube thumbnail next to the media file."""
    url = str(meta.get("thumbnail") or "").strip()
    if not url:
        url = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
    desired = str(settings.get("convert_thumbnails") or "jpg").lower().lstrip(".")
    if desired not in ("jpg", "jpeg", "png", "webp"):
        desired = "jpg"
    if desired == "jpeg":
        desired = "jpg"
    raw = media.with_name(f".{media.stem}.metadata-thumb-source")
    target = media.with_suffix(f".{desired}")
    try:
        with httpx.Client(
            timeout=30,
            follow_redirects=True,
            headers={"User-Agent": USER_AGENT},
        ) as client:
            response = client.get(url)
            response.raise_for_status()
            raw.write_bytes(response.content)
        conversion = subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-i",
                str(raw),
                "-frames:v",
                "1",
                str(target),
            ],
            capture_output=True,
            timeout=60,
        )
        if conversion.returncode != 0:
            # Fall back to the source format if ffmpeg cannot write the
            # configured conversion.
            source_ext = urlparse(url).path.rsplit(".", 1)[-1].lower()
            if source_ext not in ("jpg", "jpeg", "png", "webp"):
                source_ext = "jpg"
            if source_ext == "jpeg":
                source_ext = "jpg"
            target = media.with_suffix(f".{source_ext}")
            raw.replace(target)
    except (OSError, httpx.HTTPError, subprocess.TimeoutExpired) as exc:
        try:
            raw.unlink()
        except OSError:
            pass
        return None, f"Could not download thumbnail: {exc}"
    finally:
        try:
            raw.unlink()
        except OSError:
            pass
    for extension in THUMBNAIL_EXTENSIONS:
        candidate = media.with_suffix(extension)
        if candidate != target and candidate.exists():
            try:
                candidate.unlink()
            except OSError:
                pass
    return target, None


def _embed_thumbnail(media: Path, thumbnail: Path, file_id: int) -> tuple[bool, str]:
    info = probe_media_info(media)
    if info.get("attached_pic") is not None:
        if file_id:
            _extract_embedded_thumbnail(media, file_id, info["attached_pic"])
        return True, "Thumbnail was already embedded"
    suffix = media.suffix.lower()
    if suffix not in (".mp4", ".m4v", ".mov", ".mkv"):
        return False, f"Embedding thumbnails is not supported for {suffix or 'this'} files"
    temp = media.with_name(f".{media.stem}.metadata-embed{suffix}")
    mimetype = mimetypes.guess_type(str(thumbnail))[0] or "image/jpeg"
    if suffix == ".mkv":
        command = [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(media),
            "-attach",
            str(thumbnail),
            "-map",
            "0",
            "-c",
            "copy",
            "-metadata:s:t",
            f"mimetype={mimetype}",
            str(temp),
        ]
    else:
        command = [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(media),
            "-i",
            str(thumbnail),
            "-map",
            "0",
            "-map",
            "1",
            "-c",
            "copy",
            "-disposition:v:1",
            "attached_pic",
            "-metadata:s:v:1",
            "title=Album cover",
            "-metadata:s:v:1",
            "comment=Cover (front)",
            str(temp),
        ]
    try:
        result = subprocess.run(command, capture_output=True, timeout=300)
        if result.returncode != 0 or not temp.exists():
            return (
                False,
                (result.stderr or b"ffmpeg could not embed the thumbnail")
                .decode("utf-8", "replace")[-500:],
            )
        os.replace(temp, media)
        embedded_info = probe_media_info(media)
        if embedded_info.get("attached_pic") is not None and file_id:
            _extract_embedded_thumbnail(media, file_id, embedded_info["attached_pic"])
        else:
            probe_and_cache_thumbnail(media, file_id)
        return True, "Embedded thumbnail into the media file"
    except (OSError, subprocess.TimeoutExpired) as exc:
        return False, f"Could not embed thumbnail: {exc}"
    finally:
        try:
            temp.unlink()
        except OSError:
            pass


def metadata_candidates(scope: str = "all", channel: str | None = None) -> list[dict]:
    """Return matched-ID library files that are missing metadata or thumbnails."""
    settings = db.get_all_settings()
    write_thumbnail = bool(settings.get("write_thumbnail", False))
    embed_thumbnail = bool(settings.get("embed_thumbnail", False))
    clauses = [
        "lf.video_id IS NOT NULL",
        "lf.video_id != ''",
        "lf.video_id != 'no ID'",
    ]
    params: list[str] = []
    if scope == "channel" and channel:
        clauses.append(
            "COALESCE(NULLIF(a.channel_name, ''), NULLIF(lf.channel_name, '')) "
            "= ? COLLATE NOCASE"
        )
        params.append(channel)
    rows = db.query(
        f"""
        SELECT
            lf.id AS file_id,
            lf.path AS filepath,
            lf.video_id AS video_id,
            lf.title AS local_title,
            lf.channel_name AS local_channel,
            lf.upload_date AS local_upload_date,
            lf.thumbnail_path,
            lf.embedded_thumbnail_path,
            lf.embedded_thumbnail_checked,
            a.title AS archive_title,
            a.channel_name AS archive_channel,
            a.upload_date AS archive_upload_date,
            a.duration AS archive_duration,
            a.view_count AS archive_view_count,
            a.thumbnail AS archive_thumbnail,
            vl.title AS log_title,
            vl.upload_date AS log_upload_date
        FROM library_files lf
        LEFT JOIN archive_videos a ON a.video_id = lf.video_id
        LEFT JOIN video_log vl ON vl.video_id = lf.video_id
        WHERE {" AND ".join(clauses)}
        ORDER BY
            COALESCE(NULLIF(a.channel_name, ''), NULLIF(lf.channel_name, '')) COLLATE NOCASE,
            COALESCE(NULLIF(a.title, ''), NULLIF(lf.title, '')) COLLATE NOCASE,
            lf.id
        """,
        params,
    )
    candidates: list[dict] = []
    seen: set[str] = set()
    for row in rows:
        media = Path(row["filepath"])
        if not media.exists():
            continue
        title = row["archive_title"] or row["local_title"]
        channel_name = row["archive_channel"] or row["local_channel"]
        upload_date = row["archive_upload_date"] or row["local_upload_date"]
        missing_metadata = (
            not title
            or not channel_name
            or not upload_date
            or row["archive_duration"] is None
            or row["archive_view_count"] is None
            or not row["archive_thumbnail"]
            or not row["log_title"]
            or not row["log_upload_date"]
        )
        external = row["thumbnail_path"]
        embedded = row["embedded_thumbnail_path"]
        need_sidecar = write_thumbnail and (
            not external or not Path(external).exists()
        )
        need_embedded = embed_thumbnail and (
            not embedded or not Path(embedded).exists()
        )
        if not (missing_metadata or need_sidecar or need_embedded):
            continue
        key = _key_for(row["file_id"], row["video_id"])
        if key in seen:
            continue
        seen.add(key)
        candidates.append(
            {
                "key": key,
                "video_id": row["video_id"],
                "title": title or media.stem,
                "channel_name": channel_name or "Unknown creator",
                "filepath": str(media),
                "url": f"https://www.youtube.com/watch?v={row['video_id']}",
                "thumbnail": row["archive_thumbnail"] or "",
            }
        )
    return candidates


def update_metadata_for_key(key: str) -> dict:
    """Fetch and apply YouTube metadata for one already-matched library file."""
    row = _lookup(key)
    video_id = row["video_id"]
    if not video_id or video_id == NO_ID_PLACEHOLDER:
        return {"ok": False, "error": "This video does not have a matched YouTube ID"}
    media = Path(row["filepath"])
    if not media.exists():
        return {"ok": False, "error": "The media file is missing from disk"}
    settings = db.get_all_settings()
    cookies_path = str(settings.get("cookies_path") or "") or None
    cookies = youtube.load_cookie_dict(cookies_path)
    try:
        context = video_metadata.get_context(cookies)
        meta = video_metadata.fetch_metadata(video_id, cookies, context)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"Metadata fetch failed: {exc}"}
    if not meta.get("title") and meta.get("error"):
        return {"ok": False, "error": str(meta["error"])[:500]}
    _refresh_row_metadata(row, cookies, context, cookies_path, meta=meta)
    messages: list[str] = []
    write_thumbnail = bool(settings.get("write_thumbnail", False))
    embed_thumbnail = bool(settings.get("embed_thumbnail", False))
    thumbnail = None
    if write_thumbnail or embed_thumbnail:
        thumbnail, thumb_error = _download_metadata_thumbnail(
            media, meta, video_id, settings
        )
        if thumbnail:
            if write_thumbnail:
                db.execute(
                    "UPDATE library_files SET thumbnail_path = ? WHERE id = ?",
                    (str(thumbnail), row["file_id"]),
                )
                messages.append("Saved thumbnail file")
            if embed_thumbnail:
                embedded, embed_message = _embed_thumbnail(
                    media, thumbnail, row["file_id"]
                )
                messages.append(embed_message)
                if not embedded:
                    log.warning("Metadata thumbnail embed failed for %s: %s", key, embed_message)
            if embed_thumbnail and not write_thumbnail:
                try:
                    thumbnail.unlink()
                except OSError:
                    pass
                db.execute(
                    "UPDATE library_files SET thumbnail_path = NULL WHERE id = ?",
                    (row["file_id"],),
                )
                probe_and_cache_thumbnail(media, row["file_id"])
        elif thumb_error:
            messages.append(thumb_error)
            log.warning("Metadata thumbnail download failed for %s: %s", key, thumb_error)
    item = get_item(key)
    return {
        "ok": True,
        "item": item,
        "message": "; ".join(messages) or "Metadata updated",
        "log": "\n".join(messages) or "Metadata updated",
    }


def _rank_candidates(
    title: str, channel: str, candidates: list[dict], limit: int = 4
) -> list[dict]:
    """Rank raw YouTube results for the manual-review fallback."""
    wanted_title = _match_title(title, channel)
    seen: set[str] = set()
    ranked: list[dict] = []
    for candidate in candidates:
        video_id = str(candidate.get("video_id") or "")
        if not video_id or video_id in seen:
            continue
        seen.add(video_id)
        candidate_channel = candidate.get("channel_name") or ""
        title_score = _title_similarity(
            wanted_title, _match_title(candidate.get("title"), candidate_channel)
        )
        channel_score = _channel_similarity(channel, candidate_channel)
        item = dict(candidate)
        item["score"] = round(0.72 * title_score + 0.28 * channel_score, 3)
        ranked.append(item)
    ranked.sort(
        key=lambda item: (
            item.get("score") or 0,
            item.get("upload_date") or "",
        ),
        reverse=True,
    )
    return ranked[:limit]


def _identify_row(
    row,
    cookies_path: str | None,
    cookies: dict | None = None,
    context=None,
    recommendations: list[dict] | None = None,
) -> str:
    title = row["title"] or Path(row["filepath"]).stem
    channel = row["channel_name"] or ""
    clean_title = _match_title(title, channel)
    queries: list[str] = []
    for query in (
        title,
        clean_title,
        f"{channel} {title}" if channel else "",
        f"{channel} {clean_title}" if channel else "",
    ):
        query = query.strip()
        if query and query not in queries:
            queries.append(query)
    all_candidates: list[dict] = []
    search_errors: list[str] = []
    for query in queries[:4]:
        try:
            results = youtube.search_videos(
                query, limit=8, cookies_path=cookies_path
            )
        except youtube.YouTubeError as exc:
            search_errors.append(str(exc)[:300])
            continue
        all_candidates.extend(results)
        best, score, reason = _candidate_match(title, channel, results)
        if best:
            if cookies is None:
                cookies = youtube.load_cookie_dict(cookies_path)
            meta = _fetch_full_metadata(best["video_id"], cookies, context)
            _apply_identification(
                row["file_id"],
                best["video_id"],
                title=meta.get("title") or best.get("title"),
                channel_name=meta.get("channel_name")
                or best.get("channel_name"),
                upload_date=meta.get("upload_date")
                or best.get("upload_date"),
                duration=meta.get("duration") or best.get("duration"),
                view_count=meta.get("view_count")
                or best.get("view_count"),
                thumbnail=meta.get("thumbnail") or best.get("thumbnail"),
                filepath=row["filepath"],
                status="identified",
                confidence=round(score, 3),
                channel_id=meta.get("channel_id"),
                cookies_path=cookies_path,
            )
            _queue_metadata_update(row["file_id"], best["video_id"])
            return "matched"
    if not all_candidates and search_errors:
        return f"error:{search_errors[0]}"
    best, score, reason = _candidate_match(title, channel, all_candidates)
    _mark_not_found(row["file_id"], reason, round(score, 3) if score else None)
    if recommendations is not None:
        recommendations.extend(_rank_candidates(title, channel, all_candidates))
    return "not_found"


def identify_item(key: str) -> dict:
    row = _lookup(key)
    if row["video_id"]:
        item = get_item(_key_for(row["file_id"], row["video_id"]))
        item["recommendations"] = []
        return item
    settings = db.get_all_settings()
    cookies_path = str(settings.get("cookies_path") or "") or None
    cookies = youtube.load_cookie_dict(cookies_path)
    recommendations: list[dict] = []
    result = _identify_row(row, cookies_path, cookies, recommendations=recommendations)
    if result.startswith("error:"):
        db.execute(
            "UPDATE library_files SET id_status = 'error', id_checked_at = ?, "
            "id_error = ? WHERE id = ?",
            (db.iso(), result[6:], row["file_id"]),
        )
    item = get_item(_key_for(row["file_id"], row["video_id"]))
    item["recommendations"] = recommendations
    return item


def set_video_id(key: str, raw_video_id: str) -> dict:
    row = _lookup(key)
    video_id = extract_video_id(raw_video_id)
    settings = db.get_all_settings()
    cookies = youtube.load_cookie_dict(str(settings.get("cookies_path") or ""))
    try:
        context = video_metadata.get_context(cookies)
        meta = video_metadata.fetch_metadata(video_id, cookies, context)
    except Exception:  # noqa: BLE001
        meta = {}
    _apply_identification(
        row["file_id"],
        video_id,
        title=meta.get("title") or row["title"],
        channel_name=meta.get("channel_name") or row["channel_name"],
        upload_date=meta.get("upload_date") or row["upload_date"],
        duration=meta.get("duration"),
        view_count=meta.get("view_count"),
        thumbnail=meta.get("thumbnail"),
        filepath=row["filepath"],
        status="manual",
        confidence=1.0,
        error=None
        if meta.get("title")
        else "ID saved manually; YouTube metadata could not be fetched",
        channel_id=meta.get("channel_id"),
        cookies_path=str(settings.get("cookies_path") or "") or None,
    )
    _queue_metadata_update(row["file_id"], video_id)
    return get_item(_key_for(row["file_id"], video_id))


def _derived_identity(filepath: str) -> tuple[str, str, str | None]:
    root = _settings_root()
    path = Path(filepath)
    try:
        relative = path.relative_to(root)
    except ValueError:
        relative = path
    parts = relative.parts
    channel = parts[0] if len(parts) > 1 else "Unknown creator"
    title, upload_date = _parse_filename(path.stem, channel)
    return title, channel, upload_date


def _detach_video_id(video_id: str | None, filepath: str) -> None:
    if not video_id or video_id == NO_ID_PLACEHOLDER:
        return
    videos_row = db.query_one(
        "SELECT filepath FROM videos WHERE video_id = ?", (video_id,)
    )
    if videos_row and videos_row["filepath"] == filepath:
        db.delete_video(video_id)
    db.execute(
        "UPDATE archive_videos SET filepath = NULL "
        "WHERE video_id = ? AND filepath = ?",
        (video_id, filepath),
    )


def unmatch_video(key: str) -> dict:
    row = _lookup(key)
    filepath = row["filepath"]
    title, channel, upload_date = _derived_identity(filepath)
    _detach_video_id(row["video_id"], filepath)
    db.execute(
        "UPDATE library_files SET "
        "video_id = NULL, id_status = 'unidentified', id_checked_at = NULL, "
        "id_confidence = NULL, id_error = NULL, title = ?, channel_name = ?, "
        "upload_date = ? WHERE id = ?",
        (title, channel, upload_date, row["file_id"]),
    )
    media_naming.invalidate_cache()
    return get_item(_key_for(row["file_id"], row["video_id"]))


def mark_video_no_id(key: str) -> dict:
    row = _lookup(key)
    filepath = row["filepath"]
    title, channel, upload_date = _derived_identity(filepath)
    duration = probe_and_cache_thumbnail(filepath, row["file_id"])
    _detach_video_id(row["video_id"], filepath)
    db.execute(
        "UPDATE library_files SET "
        "video_id = ?, id_status = 'no_id', id_checked_at = ?, "
        "id_confidence = NULL, id_error = NULL, title = ?, channel_name = ?, "
        "upload_date = ?, file_duration = COALESCE(?, file_duration) "
        "WHERE id = ?",
        (
            NO_ID_PLACEHOLDER,
            db.iso(),
            title,
            channel,
            upload_date,
            duration,
            row["file_id"],
        ),
    )
    media_naming.invalidate_cache()
    return get_item(_key_for(row["file_id"], NO_ID_PLACEHOLDER))


class LibraryIdentifier:
    """Background matcher for library files that do not have video IDs."""

    def __init__(self):
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._pause = threading.Event()
        self._state = {
            "running": False,
            "paused": False,
            "scope": "",
            "mode": "",
            "channel": "",
            "total": 0,
            "processed": 0,
            "matched": 0,
            "not_found": 0,
            "failed": 0,
            "logged": 0,
            "incomplete": 0,
            "current": "",
            "started_at": "",
            "finished_at": "",
            "message": "Idle",
        }

    def status(self) -> dict:
        with self._lock:
            return dict(self._state)

    def _set(self, **values) -> None:
        with self._lock:
            self._state.update(values)

    def _where(self, scope: str, channel: str | None, mode: str) -> tuple[str, list]:
        where = _MISSING_INFO_SQL
        if mode == "metadata":
            where = f"({where} OR lf.file_duration IS NULL)"
        params: list = []
        if scope == "channel" and channel:
            where += (
                " AND COALESCE(NULLIF(a.channel_name, ''), lf.channel_name) = ?"
            )
            params.append(channel)
        return where, params

    def _pending(self, scope: str, channel: str | None, mode: str) -> int:
        where, params = self._where(scope, channel, mode)
        row = db.query_one(
            "SELECT COUNT(*) AS n FROM library_files lf "
            "LEFT JOIN archive_videos a ON a.video_id = lf.video_id "
            f"WHERE {where}",
            params,
        )
        return row["n"] if row else 0

    def start(
        self, scope: str, channel: str | None = None, mode: str = "identify"
    ) -> dict:
        scope = scope if scope in ("all", "channel") else "all"
        mode = mode if mode in ("identify", "metadata") else "identify"
        channel = (channel or "").strip()
        if scope == "channel" and not channel:
            raise LibraryError("Choose a channel to identify")
        with self._lock:
            if self._thread and self._thread.is_alive():
                return dict(self._state)
            total = self._pending(scope, channel, mode)
            if total == 0:
                self._state.update(
                    {
                        "running": False,
                        "paused": False,
                        "scope": scope,
                        "mode": mode,
                        "channel": channel,
                        "total": 0,
                        "processed": 0,
                        "matched": 0,
                        "not_found": 0,
                        "failed": 0,
                        "logged": 0,
                        "incomplete": 0,
                        "message": "No videos need identification or info"
                        if mode == "identify"
                        else "All video info is already logged",
                        "finished_at": db.iso(),
                    }
                )
                return dict(self._state)
            self._stop.clear()
            self._pause.clear()
            self._state.update(
                {
                    "running": True,
                    "paused": False,
                    "scope": scope,
                    "mode": mode,
                    "channel": channel,
                    "total": total,
                    "processed": 0,
                    "matched": 0,
                    "not_found": 0,
                    "failed": 0,
                    "logged": 0,
                    "incomplete": 0,
                    "current": "",
                    "started_at": db.iso(),
                    "finished_at": "",
                    "message": "Gathering video info…"
                    if mode == "metadata"
                    else "Scanning video IDs and info…",
                }
            )
            self._thread = threading.Thread(
                target=self._run,
                args=(scope, channel, mode),
                name="library-identifier",
                daemon=True,
            )
            self._thread.start()
            return dict(self._state)

    def pause(self) -> dict:
        self._pause.set()
        self._set(paused=True, message="Paused")
        return self.status()

    def resume(self) -> dict:
        self._pause.clear()
        self._set(paused=False, message="Identifying videos…")
        return self.status()

    def stop(self) -> dict:
        self._stop.set()
        self._pause.clear()
        return self.status()

    def _run(self, scope: str, channel: str, mode: str) -> None:
        settings = db.get_all_settings()
        cookies_path = str(settings.get("cookies_path") or "") or None
        cookies = youtube.load_cookie_dict(cookies_path)
        context = video_metadata.get_context(cookies)
        where, params = self._where(scope, channel, mode)
        rows = db.query(
            _BASE_SELECT + f" WHERE {where} ORDER BY lf.id", params
        )
        try:
            for row in rows:
                if self._stop.is_set():
                    break
                while self._pause.is_set() and not self._stop.is_set():
                    time.sleep(0.5)
                if self._stop.is_set():
                    break
                current = db.query_one(
                    _BASE_SELECT + " WHERE lf.id = ?", (row["file_id"],)
                )
                if not current:
                    continue
                if current["video_id"]:
                    logged = db.query_one(
                        "SELECT title, upload_date FROM video_log WHERE video_id = ?",
                        (current["video_id"],),
                    )
                    if (
                        logged
                        and logged["title"]
                        and logged["upload_date"]
                        and (
                            mode != "metadata"
                            or current["file_duration"] is not None
                        )
                    ):
                        continue
                self._set(current=current["title"] or current["filepath"])
                if not current["video_id"]:
                    result = _identify_row(
                        current, cookies_path, cookies, context
                    )
                else:
                    result = _refresh_row_metadata(current, cookies, context, cookies_path)
                if result.startswith("error:"):
                    db.execute(
                        "UPDATE library_files SET id_status = 'error', "
                        "id_checked_at = ?, id_error = ? WHERE id = ?",
                        (db.iso(), result[6:], current["file_id"]),
                    )
                with self._lock:
                    self._state["processed"] += 1
                    if result == "matched":
                        self._state["matched"] += 1
                    elif result == "not_found":
                        self._state["not_found"] += 1
                    elif result.startswith("error"):
                        self._state["failed"] += 1
                if result in ("matched", "logged", "partial"):
                    video_row = db.query_one(
                        "SELECT video_id FROM library_files WHERE id = ?",
                        (current["file_id"],),
                    )
                    logged = None
                    if video_row and video_row["video_id"]:
                        logged = db.query_one(
                            "SELECT title, upload_date FROM video_log "
                            "WHERE video_id = ?",
                            (video_row["video_id"],),
                        )
                    with self._lock:
                        if (
                            logged
                            and logged["title"]
                            and logged["upload_date"]
                        ):
                            self._state["logged"] += 1
                        else:
                            self._state["incomplete"] += 1
                time.sleep(0.25)
            self._set(
                running=False,
                paused=False,
                current="",
                finished_at=db.iso(),
                message=(
                    ("Gathering stopped" if mode == "metadata" else "ID scan stopped")
                    if self._stop.is_set()
                    else ("Gathering complete" if mode == "metadata" else "ID scan complete")
                ),
            )
        except Exception as exc:  # noqa: BLE001
            log.exception("Library identification failed")
            self._set(
                running=False,
                paused=False,
                current="",
                finished_at=db.iso(),
                message=f"Video info gathering failed: {str(exc)[:300]}",
            )


IDENTIFIER = LibraryIdentifier()


class DurationProber:
    """Fill missing local runtimes in the background with ffprobe."""

    def __init__(self):
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()

    def start(self) -> None:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop.clear()
            self._thread = threading.Thread(
                target=self._run, name="library-durations", daemon=True
            )
            self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        rows = db.query(
            "SELECT id, path FROM library_files "
            "WHERE missing = 0 AND file_duration IS NULL "
            "ORDER BY added_at DESC, id"
        )
        if not rows:
            return
        probed = 0
        for row in rows:
            if self._stop.is_set():
                break
            if not Path(row["path"]).exists():
                continue
            duration = probe_and_cache_thumbnail(row["path"], row["id"])
            if duration:
                db.execute(
                    "UPDATE library_files SET file_duration = ? "
                    "WHERE id = ? AND file_duration IS NULL",
                    (duration, row["id"]),
                )
                probed += 1
            time.sleep(0.01)
        log.info("Probed %s local video runtimes", probed)


DURATION_PROBER = DurationProber()


class ChannelAvatarBackfiller:
    """Populate missing Library channel avatars once, in the background."""

    def __init__(self):
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()

    def start(self) -> None:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop.clear()
            self._thread = threading.Thread(
                target=self._run, name="library-avatars", daemon=True
            )
            self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        rows = db.query(
            """
            SELECT
                COALESCE(NULLIF(a.channel_name, ''),
                         NULLIF(lf.channel_name, '')) AS name,
                MAX(a.channel_id) AS channel_id
            FROM library_files lf
            LEFT JOIN archive_videos a ON a.video_id = lf.video_id
            WHERE COALESCE(NULLIF(a.channel_name, ''),
                           NULLIF(lf.channel_name, '')) IS NOT NULL
            GROUP BY name
            """
        )
        settings = db.get_all_settings()
        cookies_path = str(settings.get("cookies_path") or "") or None
        fetched = 0
        for row in rows:
            if self._stop.is_set():
                break
            name = row["name"]
            existing = db.library_channel_avatar(name)
            if existing and existing.get("thumbnail"):
                continue
            if ensure_channel_avatar(name, row["channel_id"], cookies_path):
                fetched += 1
            time.sleep(0.1)
        if fetched:
            log.info("Cached %s Library channel avatar(s)", fetched)


AVATAR_BACKFILLER = ChannelAvatarBackfiller()


def _lookup(key: str):
    key = str(key or "")
    if key.startswith("file-"):
        try:
            file_id = int(key[5:])
        except ValueError as exc:
            raise LibraryError("Invalid library item") from exc
        row = db.query_one(
            _BASE_SELECT + " WHERE lf.id = ?", (file_id,)
        )
        if not row:
            raise LibraryError("Video not found in the library")
        return row
    row = db.query_one(
        _BASE_SELECT + " WHERE lf.video_id = ? ORDER BY lf.id LIMIT 1", (key,)
    )
    if not row:
        raise LibraryError("Video not found in the library")
    return row


def get_item(key: str) -> dict:
    row = _lookup(key)
    return _item(row, _settings_root())


def media_path(key: str) -> Path:
    item = get_item(key)
    path = _checked_path(item["filepath"], _settings_root())
    if not path.exists():
        raise LibraryError("The video file is missing from disk")
    return path


def thumbnail_path(key: str) -> Path:
    row = _lookup(key)
    external = row["thumbnail_path"]
    if external:
        path = _checked_path(external, _settings_root())
        if path.exists():
            return path
    embedded = row["embedded_thumbnail_path"]
    if embedded and Path(embedded).exists():
        return Path(embedded)
    media = _checked_path(row["filepath"], _settings_root())
    if media.exists():
        probe_and_cache_thumbnail(media, row["file_id"])
        row = _lookup(key)
        embedded = row["embedded_thumbnail_path"]
        if embedded and Path(embedded).exists():
            return Path(embedded)
    raise LibraryError("No thumbnail available for this video")


def _safe_file_stem(value: str, old_suffix: str) -> str:
    raw = str(value or "").strip()
    if not raw:
        raise LibraryError("Enter a file name")
    if old_suffix and raw.lower().endswith(old_suffix.lower()):
        raw = raw[: -len(old_suffix)]
    raw = Path(raw).name
    raw = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", raw)
    raw = raw.strip(" .")
    if not raw:
        raise LibraryError("Enter a valid file name")
    return raw


def rename_video(
    key: str,
    *,
    title: str | None = None,
    filename: str | None = None,
    rename_thumbnail: bool = True,
) -> dict:
    row = _lookup(key)
    item = _item(row, _settings_root())
    root = _settings_root()
    old_path = _checked_path(item["filepath"], root)
    new_title = (title or "").strip() or None
    new_path = old_path
    new_thumb = row["thumbnail_path"]

    if filename is not None and str(filename).strip():
        stem = _safe_file_stem(filename, old_path.suffix)
        candidate = old_path.with_name(stem + old_path.suffix)
        if candidate != old_path:
            if candidate.exists():
                raise LibraryError(
                    f'A file named "{candidate.name}" already exists'
                )
            moves: list[tuple[Path, Path]] = []
            if rename_thumbnail:
                for extension in THUMBNAIL_EXTENSIONS:
                    old_thumb = old_path.with_suffix(extension)
                    if not old_thumb.exists():
                        continue
                    target_thumb = candidate.with_suffix(extension)
                    if target_thumb.exists():
                        raise LibraryError(
                            f'A thumbnail named "{target_thumb.name}" already exists'
                        )
                    moves.append((old_thumb, target_thumb))
            try:
                old_path.rename(candidate)
            except OSError as exc:
                raise LibraryError(f"Could not rename the video file: {exc}") from exc
            moved: list[tuple[Path, Path]] = []
            try:
                for old_thumb, target_thumb in moves:
                    old_thumb.rename(target_thumb)
                    moved.append((old_thumb, target_thumb))
                    if str(old_thumb) == str(new_thumb):
                        new_thumb = str(target_thumb)
            except OSError as exc:
                for old_thumb, target_thumb in reversed(moved):
                    try:
                        target_thumb.rename(old_thumb)
                    except OSError:
                        pass
                try:
                    candidate.rename(old_path)
                except OSError:
                    pass
                raise LibraryError(f"Could not rename the thumbnail: {exc}") from exc
            new_path = candidate

    updates = []
    params: list = []
    if new_path != old_path:
        updates.append("path = ?")
        params.append(str(new_path))
        updates.append("thumbnail_path = ?")
        params.append(new_thumb)
    if new_title:
        updates.append("title = ?")
        params.append(new_title)
    if updates:
        assignments = ", ".join(updates)
        db.execute(
            f"UPDATE library_files SET {assignments} WHERE id = ?",
            (*params, row["file_id"]),
        )
    video_id = row["video_id"]
    if video_id:
        db_updates = []
        db_params: list = []
        if new_path != old_path:
            db_updates.append("filepath = ?")
            db_params.append(str(new_path))
        if new_title:
            db_updates.append("title = ?")
            db_params.append(new_title)
        if db_updates:
            assignments = ", ".join(db_updates)
            db.execute(
                f"UPDATE videos SET {assignments} WHERE video_id = ?",
                (*db_params, video_id),
            )
            db.execute(
                f"UPDATE archive_videos SET {assignments} WHERE video_id = ?",
                (*db_params, video_id),
            )
        if new_path != old_path:
            db.execute(
                "UPDATE jobs SET filepath = ? WHERE video_id = ? AND filepath = ?",
                (str(new_path), video_id, str(old_path)),
            )
    media_naming.invalidate_cache()
    return get_item(item["key"])


def delete_video(
    key: str,
    *,
    remove_from_archive: bool = False,
    archive=None,
) -> dict:
    row = _lookup(key)
    item = _item(row, _settings_root())
    video_id = row["video_id"]
    if video_id and db.job_exists_for_video(video_id):
        raise LibraryError("Cancel or finish the active download before deleting")
    root = _settings_root()
    path = _checked_path(item["filepath"], root)
    removed_files = []
    candidates = [path]
    if row["thumbnail_path"]:
        candidates.append(Path(row["thumbnail_path"]))
    if row["embedded_thumbnail_path"]:
        candidates.append(Path(row["embedded_thumbnail_path"]))
    for extension in THUMBNAIL_EXTENSIONS:
        candidates.append(path.with_suffix(extension))
    seen: set[str] = set()
    for target in candidates:
        text = str(target)
        if text in seen:
            continue
        seen.add(text)
        try:
            if target.exists():
                target.unlink()
                removed_files.append(text)
        except OSError as exc:
            raise LibraryError(f"Could not delete {target.name}: {exc}") from exc

    db.execute("DELETE FROM library_files WHERE id = ?", (row["file_id"],))
    if video_id:
        remaining = db.query_one(
            "SELECT COUNT(*) AS n FROM library_files WHERE video_id = ?",
            (video_id,),
        )
        videos_row = db.query_one(
            "SELECT filepath FROM videos WHERE video_id = ?", (video_id,)
        )
        if videos_row and videos_row["filepath"] == str(path):
            db.delete_video(video_id)
        db.execute(
            "UPDATE archive_videos SET filepath = NULL "
            "WHERE video_id = ? AND filepath = ?",
            (video_id, str(path)),
        )
        db.execute(
            "UPDATE jobs SET filepath = NULL WHERE video_id = ? AND filepath = ?",
            (video_id, str(path)),
        )
    else:
        remaining = None

    warning = None
    archive_removed = False
    if remove_from_archive and video_id and archive is not None:
        if remaining and remaining["n"]:
            warning = "Other library files still use this video ID; archive entry was kept"
        else:
            try:
                archive.remove_from_archive([video_id])
                archive_removed = True
            except Exception as exc:  # noqa: BLE001
                warning = str(exc)
                log.warning("Could not remove %s from archive: %s", video_id, exc)
    media_naming.invalidate_cache()
    return {
        "ok": True,
        "key": item["key"],
        "video_id": video_id,
        "removed_files": removed_files,
        "archive_removed": archive_removed,
        "warning": warning,
    }


def bulk_redownload(keys: list[str], manager) -> dict:
    queued = 0
    skipped = 0
    missing = 0
    errors: list[str] = []
    for key in dict.fromkeys(str(value) for value in keys if value):
        try:
            item = get_item(key)
        except LibraryError as exc:
            errors.append(str(exc))
            continue
        if not item.get("video_id"):
            missing += 1
            continue
        if db.job_exists_for_video(item["video_id"]):
            skipped += 1
            continue
        try:
            manager.enqueue(
                url=item["url"],
                video_id=item["video_id"],
                title=item["title"],
                channel_name=item["channel_name"],
                thumbnail=item.get("thumbnail"),
                job_type="manual-force",
            )
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{item['title']}: {exc}")
            continue
        queued += 1
    return {
        "ok": True,
        "queued": queued,
        "skipped": skipped,
        "missing": missing,
        "errors": errors,
    }


def bulk_delete(
    keys: list[str],
    *,
    remove_from_archive: bool = False,
    archive=None,
) -> dict:
    deleted = 0
    removed_files = 0
    archive_ids_to_remove: list[str] = []
    errors: list[str] = []
    warnings: list[str] = []
    for key in dict.fromkeys(str(value) for value in keys if value):
        try:
            result = delete_video(
                key, remove_from_archive=False, archive=None
            )
        except LibraryError as exc:
            errors.append(str(exc))
            continue
        deleted += 1
        removed_files += len(result.get("removed_files") or [])
        video_id = result.get("video_id")
        if remove_from_archive and video_id:
            remaining = db.query_one(
                "SELECT COUNT(*) AS n FROM library_files WHERE video_id = ?",
                (video_id,),
            )
            if not remaining or not remaining["n"]:
                archive_ids_to_remove.append(video_id)
    if remove_from_archive and archive is not None and archive_ids_to_remove:
        try:
            archive.remove_from_archive(archive_ids_to_remove)
        except Exception as exc:  # noqa: BLE001
            warnings.append(str(exc))
    return {
        "ok": True,
        "deleted": deleted,
        "removed_files": removed_files,
        "archive_removed": len(archive_ids_to_remove)
        if remove_from_archive and not warnings
        else 0,
        "errors": errors,
        "warnings": warnings,
    }
