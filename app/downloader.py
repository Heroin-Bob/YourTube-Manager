"""Download queue and subprocess engine."""

from __future__ import annotations

import logging
import os
import signal
import subprocess
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import db
from .config import YTDLP_PATH
from .errors import summarize_download_error

log = logging.getLogger(__name__)

SEP = "\x1f"  # unit separator for machine-readable yt-dlp output
_ARCHIVE_CACHE: dict[str, tuple[float, int, set[str]]] = {}
_ARCHIVE_LOCK = threading.Lock()


def extract_video_id(url: str) -> str | None:
    if not url:
        return None
    parsed = urlparse(url if "://" in url else "https://" + url)
    host = (parsed.netloc or "").lower()
    if "youtu.be" in host:
        value = parsed.path.strip("/").split("/")[0]
        return value or None
    if "youtube.com" in host:
        if parsed.path == "/watch":
            return (parse_qs(parsed.query).get("v") or [None])[0]
        parts = parsed.path.strip("/").split("/")
        if len(parts) >= 2 and parts[0] in ("shorts", "live", "embed"):
            return parts[1]
    return None


def archive_ids(path: str) -> set[str]:
    if not path:
        return set()
    try:
        stat = os.stat(path)
    except OSError:
        return set()
    key = (stat.st_mtime, stat.st_size)
    with _ARCHIVE_LOCK:
        cached = _ARCHIVE_CACHE.get(path)
        if cached and cached[0] == key[0] and cached[1] == key[1]:
            return cached[2]
    ids: set[str] = set()
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as handle:
            for line in handle:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                ids.add(line.split()[-1])
    except OSError:
        pass
    with _ARCHIVE_LOCK:
        _ARCHIVE_CACHE[path] = (key[0], key[1], ids)
    return ids


def is_video_known(video_id: str | None, settings: dict | None = None) -> bool:
    if not video_id:
        return False
    settings = settings or db.get_all_settings()
    if db.video_known(video_id):
        return True
    if settings.get("use_archive", True):
        if video_id in archive_ids(str(settings.get("archive_path") or "")):
            return True
    return False


def append_archive_entry(video_id: str | None, path: str) -> None:
    """Record a video that was downloaded while bypassing the archive."""
    if not video_id or not path:
        return
    if video_id in archive_ids(path):
        return
    with _ARCHIVE_LOCK:
        try:
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            with open(path, "a", encoding="utf-8") as handle:
                handle.write(f"youtube {video_id}\n")
        except OSError:
            log.warning("Could not append %s to download archive", video_id)
        _ARCHIVE_CACHE.pop(path, None)


class DownloadManager:
    def __init__(self, on_complete=None):
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._lock = threading.RLock()
        self._active: set[int] = set()
        self._procs: dict[int, subprocess.Popen] = {}
        self._cancel_requested: set[int] = set()
        self._on_complete = on_complete

    # -- lifecycle ---------------------------------------------------------

    def start(self) -> None:
        # Any job that was mid-flight when the container stopped can't be resumed
        # safely, so surface it as failed with a clear reason.
        rows = db.query("SELECT id FROM jobs WHERE status = 'running'")
        for row in rows:
            db.update_job(
                row["id"],
                {
                    "status": "failed",
                    "error": "Interrupted by application restart",
                    "finished_at": db.iso(),
                },
            )
        self._stop.clear()
        self._thread = threading.Thread(target=self._dispatcher, name="download-dispatcher", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        with self._lock:
            procs = list(self._procs.values())
        for proc in procs:
            self._terminate(proc)
        if self._thread:
            self._thread.join(timeout=5)

    # -- queue -------------------------------------------------------------

    def enqueue(self, **kwargs) -> int:
        video_id = kwargs.get("video_id")
        url = kwargs.get("url")
        with self._lock:
            existing = db.find_active_job(video_id=video_id, url=url)
            if existing:
                return existing["id"]
            previous = db.newest_job_for_video(video_id=video_id, url=url)
            if previous:
                # Reuse the existing row so a retried or re-downloaded video
                # never appears twice in the queue.
                db.delete_duplicate_jobs(video_id, url, keep_id=previous["id"])
                db.reset_job_for_retry(previous["id"])
                self._wake.set()
                return previous["id"]
            job_id = db.add_job(**kwargs)
        self._wake.set()
        return job_id

    def enqueue_metadata(self, item: dict) -> dict:
        """Queue a metadata-only update for one library file."""
        key = str(item.get("key") or "")
        if not key:
            return {"id": None, "created": False}
        with self._lock:
            existing = db.query_one(
                "SELECT id FROM jobs WHERE job_type = 'metadata' "
                "AND library_key = ? AND status IN ('queued', 'running') "
                "ORDER BY id DESC LIMIT 1",
                (key,),
            )
            if existing:
                return {"id": existing["id"], "created": False}
            job_id = db.add_job(
                url=str(item.get("url") or f"metadata://{key}"),
                video_id=item.get("video_id"),
                title=item.get("title"),
                channel_name=item.get("channel_name"),
                thumbnail=item.get("thumbnail"),
                job_type="metadata",
                library_key=key,
            )
        self._wake.set()
        return {"id": job_id, "created": True}

    def retry(self, job_id: int) -> int | None:
        """Reuse the failed job row so a retry never creates a duplicate."""
        job = db.get_job(job_id)
        if not job:
            return None
        if job["status"] in ("queued", "running"):
            return job_id
        if job["status"] == "completed":
            return None
        video_id = job.get("video_id")
        url = job.get("url")
        with self._lock:
            existing = db.find_active_job(
                video_id=video_id, url=url, exclude_id=job_id
            )
            if existing:
                db.delete_duplicate_jobs(video_id, url, keep_id=existing["id"])
                return existing["id"]
            db.delete_duplicate_jobs(video_id, url, keep_id=job_id)
            db.reset_job_for_retry(job_id)
        self._wake.set()
        return job_id

    def cancel(self, job_id: int) -> bool:
        job = db.get_job(job_id)
        if not job:
            return False
        if job["status"] == "queued":
            db.update_job(
                job_id,
                {"status": "cancelled", "error": "Cancelled", "finished_at": db.iso()},
            )
            return True
        if job["status"] == "running":
            with self._lock:
                self._cancel_requested.add(job_id)
                proc = self._procs.get(job_id)
            if proc:
                self._terminate(proc)
            return True
        return False

    def active_count(self) -> int:
        with self._lock:
            return len(self._active)

    # -- dispatcher --------------------------------------------------------

    def _dispatcher(self) -> None:
        while not self._stop.is_set():
            try:
                settings = db.get_all_settings()
                max_concurrent = max(1, int(settings.get("max_concurrent") or 2))
                with self._lock:
                    slots = max_concurrent - len(self._active)
                if slots > 0:
                    for job in db.queued_jobs(slots):
                        with self._lock:
                            if job["id"] in self._active:
                                continue
                            self._active.add(job["id"])
                        thread = threading.Thread(
                            target=self._run_job,
                            args=(job["id"],),
                            name=f"download-{job['id']}",
                            daemon=True,
                        )
                        thread.start()
            except Exception:  # noqa: BLE001
                log.exception("Download dispatcher error")
            self._wake.wait(timeout=1.5)
            self._wake.clear()

    # -- job execution -----------------------------------------------------

    def _run_job(self, job_id: int) -> None:
        job = db.get_job(job_id)
        if not job:
            with self._lock:
                self._active.discard(job_id)
            return

        settings = db.get_all_settings()
        download_dir = Path(str(settings.get("download_dir") or "/downloads")).expanduser()
        try:
            download_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            self._finish(
                job_id,
                "failed",
                error=f"Cannot create download directory {download_dir}: {exc}",
            )
            with self._lock:
                self._active.discard(job_id)
            return

        db.update_job(
            job_id,
            {
                "status": "running",
                "started_at": db.iso(),
                "progress": 0,
                "error": None,
            },
        )

        if job.get("job_type") == "metadata":
            self._run_metadata_job(job_id, job)
            with self._lock:
                self._active.discard(job_id)
            self._wake.set()
            return

        cmd = self._build_command(job, settings, download_dir)
        force = job.get("job_type") == "manual-force"
        log.info("Starting job %s: %s", job_id, " ".join(cmd))
        lines: list[str] = []
        last_progress_write = 0.0
        filepath = None
        video_id = job.get("video_id")
        title = job.get("title")
        channel_name = job.get("channel_name")
        channel_id = None
        thumbnail = job.get("thumbnail")
        upload_date = None
        duration = None
        view_count = None

        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                start_new_session=True,
                cwd=str(download_dir),
            )
        except OSError as exc:
            self._finish(job_id, "failed", error=f"Could not start yt-dlp: {exc}")
            with self._lock:
                self._active.discard(job_id)
            return

        with self._lock:
            self._procs[job_id] = proc

        try:
            assert proc.stdout is not None
            for raw_line in proc.stdout:
                line = raw_line.rstrip("\r\n")
                if not line:
                    continue
                if line.startswith("PROG" + SEP):
                    self._handle_progress(job_id, line, last_progress_write)
                    last_progress_write = time.time()
                    continue
                if line.startswith("META" + SEP):
                    parts = line.split(SEP)
                    if len(parts) >= 9:
                        video_id = parts[1] if parts[1] != "NA" else video_id
                        title = parts[2] if parts[2] != "NA" else title
                        channel_name = parts[3] if parts[3] != "NA" else channel_name
                        channel_id = parts[4] if parts[4] != "NA" else None
                        upload_date = parts[5] if parts[5] != "NA" else None
                        thumbnail = parts[6] if parts[6] != "NA" else thumbnail
                        try:
                            duration = int(float(parts[7])) if parts[7] != "NA" else None
                        except (TypeError, ValueError):
                            duration = None
                        try:
                            view_count = int(float(parts[8])) if parts[8] != "NA" else None
                        except (TypeError, ValueError):
                            view_count = None
                        db.update_job(
                            job_id,
                            {
                                "video_id": video_id,
                                "title": title,
                                "channel_name": channel_name,
                                "thumbnail": thumbnail,
                            },
                        )
                    continue
                if line.startswith("FILE" + SEP):
                    parts = line.split(SEP, 1)
                    if len(parts) == 2 and parts[1] != "NA":
                        filepath = parts[1]
                    continue
                lines.append(line)
                if len(lines) > 400:
                    lines = lines[-400:]
                if line.startswith("ERROR:"):
                    db.update_job(job_id, {"error": line[:1000]})

            returncode = proc.wait()
        except Exception as exc:  # noqa: BLE001
            log.exception("Job %s failed while reading output", job_id)
            self._terminate(proc)
            returncode = -1
            lines.append(f"Manager error: {exc}")
        finally:
            with self._lock:
                self._procs.pop(job_id, None)
                cancelled = job_id in self._cancel_requested
                self._cancel_requested.discard(job_id)

        log_text = "\n".join(lines)[-30000:]
        if cancelled:
            self._finish(
                job_id,
                "cancelled",
                error="Cancelled by user",
                log=log_text,
                video_id=video_id,
                title=title,
                channel_name=channel_name,
                thumbnail=thumbnail,
                filepath=filepath,
            )
        elif returncode == 0:
            if not filepath and video_id:
                archived = db.archive_video(video_id)
                if archived:
                    filepath = archived.get("filepath") or filepath
                if not filepath:
                    known = db.query_one(
                        "SELECT filepath FROM videos WHERE video_id = ? "
                        "AND filepath IS NOT NULL AND filepath != '' LIMIT 1",
                        (video_id,),
                    )
                    if known:
                        filepath = known["filepath"]
            if force and settings.get("use_archive", True):
                append_archive_entry(video_id, str(settings.get("archive_path") or ""))
            db.record_video(
                video_id=video_id or f"job-{job_id}",
                channel_pk=job.get("channel_pk"),
                title=title,
                channel_name=channel_name,
                upload_date=upload_date,
                url=job["url"],
                filepath=filepath,
                status="downloaded",
            )
            if video_id and settings.get("use_archive", True):
                db.record_archive_metadata(
                    video_id=video_id,
                    title=title,
                    channel_name=channel_name,
                    upload_date=upload_date,
                    filepath=filepath,
                    thumbnail=thumbnail,
                )
            if video_id:
                db.cache_video_metadata(
                    video_id=video_id,
                    title=title,
                    channel_id=channel_id,
                    channel_name=channel_name,
                    upload_date=upload_date,
                    duration=duration,
                    view_count=view_count,
                    thumbnail=thumbnail,
                    filepath=filepath,
                )
            if video_id:
                db.upsert_video_log(
                    video_id,
                    title=title,
                    upload_date=upload_date,
                    channel_name=channel_name,
                    source="download",
                )
            if filepath:
                try:
                    from .library import cache_embedded_thumbnail, index_file

                    index_file(filepath)
                    if settings.get("embed_thumbnail", False):
                        cache_embedded_thumbnail(filepath)
                except Exception:  # noqa: BLE001
                    log.debug("Could not update library index for %s", filepath)
            self._finish(
                job_id,
                "completed",
                log=log_text,
                video_id=video_id,
                title=title,
                channel_name=channel_name,
                thumbnail=thumbnail,
                filepath=filepath,
                progress=100,
            )
            if self._on_complete:
                try:
                    self._on_complete(db.get_job(job_id))
                except Exception:  # noqa: BLE001
                    log.exception("Completion callback failed")
        else:
            tail = "\n".join(lines[-20:])[-3000:]
            raw_error = f"yt-dlp exited with code {returncode}" + (
                f"\n{tail}" if tail else ""
            )
            self._finish(
                job_id,
                "failed",
                error=summarize_download_error(raw_error),
                log=log_text,
                video_id=video_id,
                title=title,
                channel_name=channel_name,
                thumbnail=thumbnail,
                filepath=filepath,
            )

        with self._lock:
            self._active.discard(job_id)
        self._wake.set()

    def _run_metadata_job(self, job_id: int, job: dict) -> None:
        from . import library

        key = str(job.get("library_key") or "")
        db.update_job(
            job_id,
            {"progress": 15, "log": "Retrieving YouTube metadata…"},
        )
        try:
            result = library.update_metadata_for_key(key)
        except Exception as exc:  # noqa: BLE001
            log.exception("Metadata update failed for %s", key)
            self._finish(
                job_id,
                "failed",
                error=str(exc)[:1000],
                log=f"Metadata update failed: {exc}",
            )
            return
        if not result.get("ok"):
            self._finish(
                job_id,
                "failed",
                error=str(result.get("error") or "Metadata update failed")[:1000],
                log=str(result.get("log") or result.get("error") or "Metadata update failed"),
            )
            return
        item = result.get("item") or {}
        self._finish(
            job_id,
            "completed",
            progress=100,
            log=str(result.get("log") or result.get("message") or "Metadata updated"),
            video_id=item.get("video_id") or job.get("video_id"),
            title=item.get("title") or job.get("title"),
            channel_name=item.get("channel_name") or job.get("channel_name"),
            thumbnail=item.get("thumbnail") or job.get("thumbnail"),
            filepath=item.get("filepath") or job.get("filepath"),
        )

    def _handle_progress(self, job_id: int, line: str, last_write: float) -> None:
        parts = line.split(SEP)
        if len(parts) < 6:
            return

        def number(value: str) -> float | None:
            try:
                return float(value)
            except (TypeError, ValueError):
                return None

        downloaded = number(parts[1]) or 0
        total = number(parts[2]) or number(parts[3]) or 0
        speed = number(parts[4])
        eta = number(parts[5])
        progress = (downloaded / total * 100) if total else 0
        now = time.time()
        # Keep DB writes reasonable even if yt-dlp becomes chatty.
        if now - last_write < 0.35 and progress < 100:
            return
        db.update_job(
            job_id,
            {
                "downloaded_bytes": int(downloaded),
                "total_bytes": int(total),
                "speed": speed,
                "eta": int(eta) if eta is not None else None,
                "progress": round(min(progress, 100.0), 2),
            },
        )

    def _finish(self, job_id: int, status: str, **values) -> None:
        values["status"] = status
        values.setdefault("finished_at", db.iso())
        db.update_job(job_id, values)

    def _terminate(self, proc: subprocess.Popen) -> None:
        if proc.poll() is not None:
            return
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            try:
                proc.terminate()
            except OSError:
                return

        def force_kill():
            try:
                if proc.poll() is None:
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except (ProcessLookupError, PermissionError, OSError):
                pass

        timer = threading.Timer(5.0, force_kill)
        timer.daemon = True
        timer.start()

    # -- command construction ---------------------------------------------

    def _build_command(
        self, job: dict, settings: dict, download_dir: Path
    ) -> list[str]:
        template = str(settings.get("naming_template") or "%(title)s.%(ext)s")
        if job.get("channel_pk"):
            channel = db.get_channel(int(job["channel_pk"]))
            if channel and channel.get("naming_template"):
                template = str(channel["naming_template"])
        output = str(download_dir / template)
        cmd = [
            YTDLP_PATH,
            "--ignore-config",
            "--newline",
            "--no-colors",
            "--no-simulate",
            "--no-quiet",
            "--progress",
            "--progress-template",
            "download:PROG"
            + SEP
            + "%(progress.downloaded_bytes)s"
            + SEP
            + "%(progress.total_bytes)s"
            + SEP
            + "%(progress.total_bytes_estimate)s"
            + SEP
            + "%(progress.speed)s"
            + SEP
            + "%(progress.eta)s",
            "--print",
            "before_dl:META"
            + SEP
            + "%(id)s"
            + SEP
            + "%(title)s"
            + SEP
            + "%(channel)s"
            + SEP
            + "%(channel_id)s"
            + SEP
            + "%(upload_date)s"
            + SEP
            + "%(thumbnail)s"
            + SEP
            + "%(duration)s"
            + SEP
            + "%(view_count)s",
            "--print",
            "after_move:FILE" + SEP + "%(filepath)s",
            "--no-playlist",
            "--socket-timeout",
            "30",
            "--retries",
            str(int(settings.get("retries") or 5)),
            "--fragment-retries",
            str(int(settings.get("fragment_retries") or 5)),
            "--concurrent-fragments",
            str(int(settings.get("concurrent_fragments") or 1)),
            "--trim-filenames",
            "240",
            "-f",
            str(settings.get("format_selector") or "best"),
            "-o",
            output,
        ]

        merge = str(settings.get("merge_output_format") or "").strip()
        if merge:
            cmd += ["--merge-output-format", merge]
        force = job.get("job_type") == "manual-force"
        if settings.get("use_archive", True) and not force:
            archive = str(settings.get("archive_path") or "")
            if archive:
                Path(archive).parent.mkdir(parents=True, exist_ok=True)
                cmd += ["--download-archive", archive]
        if force:
            cmd += ["--force-overwrites"]
        cookies = str(settings.get("cookies_path") or "")
        if settings.get("cookies_enabled", True) and cookies:
            try:
                if Path(cookies).is_file() and Path(cookies).stat().st_size > 120:
                    cmd += ["--cookies", cookies]
            except OSError:
                pass
        rate_limit = str(settings.get("rate_limit") or "").strip()
        if rate_limit:
            cmd += ["--limit-rate", rate_limit]
        sleep_requests = float(settings.get("sleep_requests") or 0)
        if sleep_requests > 0:
            cmd += ["--sleep-requests", str(sleep_requests)]
        sleep_interval = float(settings.get("sleep_interval") or 0)
        if sleep_interval > 0:
            cmd += ["--sleep-interval", str(sleep_interval)]
            max_sleep = float(settings.get("max_sleep_interval") or 0)
            if max_sleep >= sleep_interval:
                cmd += ["--max-sleep-interval", str(max_sleep)]
        if settings.get("write_thumbnail", True):
            cmd += ["--write-thumbnail"]
            convert = str(settings.get("convert_thumbnails") or "").strip()
            if convert:
                cmd += ["--convert-thumbnails", convert]
        if settings.get("embed_metadata", False):
            cmd += ["--embed-metadata"]
        if settings.get("embed_thumbnail", False):
            cmd += ["--embed-thumbnail"]
        if settings.get("restrict_filenames", False):
            cmd += ["--restrict-filenames"]
        if settings.get("windows_filenames", False):
            cmd += ["--windows-filenames"]
        player_client = str(settings.get("player_client") or "").strip()
        if player_client:
            cmd += ["--extractor-args", f"youtube:player-client={player_client}"]
        if settings.get("sponsorblock_enabled", False):
            categories = [
                str(item)
                for item in (settings.get("sponsorblock_categories") or [])
                if str(item)
            ] or ["sponsor"]
            cmd += ["--sponsorblock-remove", ",".join(categories)]

        cmd.append(job["url"])
        return cmd
