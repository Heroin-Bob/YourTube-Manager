"""SQLite persistence layer.

We intentionally keep the data model small and boring so the app is easy to
back up: a single SQLite file plus the yt-dlp archive file in /config.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

from .config import ARCHIVE_DEFAULT, CONFIG_DIR, COOKIES_DEFAULT, DB_PATH, DEFAULT_DOWNLOAD_DIR

_write_lock = threading.RLock()
_local = threading.local()

# Keep the default template aligned with the user's existing manual workflow:
# Channel/Year/Channel - SYYYY SMM DD - Title.mp4
DEFAULT_NAMING_TEMPLATE = (
    "%(channel)s/%(upload_date>%Y)s/"
    "%(channel)s - S%(upload_date>%Y)sE%(upload_date>%m)02s%(upload_date>%d)02s"
    " - %(title).200s.%(ext)s"
)

DEFAULT_SETTINGS: dict[str, Any] = {
    # Storage
    "download_dir": DEFAULT_DOWNLOAD_DIR,
    # Naming
    "naming_template": DEFAULT_NAMING_TEMPLATE,
    "restrict_filenames": False,
    "windows_filenames": False,
    # Download behaviour
    "format_selector": (
        "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo*+bestaudio/best"
    ),
    "merge_output_format": "mp4",
    "max_concurrent": 2,
    "rate_limit": "10M",
    "retries": 5,
    "fragment_retries": 5,
    "concurrent_fragments": 1,
    "sleep_requests": 0.75,
    "sleep_interval": 5,
    "max_sleep_interval": 10,
    "player_client": "",
    "sponsorblock_enabled": False,
    "sponsorblock_categories": ["sponsor"],
    "write_thumbnail": False,
    "convert_thumbnails": "jpg",
    "embed_metadata": False,
    "embed_thumbnail": True,
    "use_archive": True,
    "archive_path": str(ARCHIVE_DEFAULT),
    "cookies_enabled": True,
    "cookies_path": str(COOKIES_DEFAULT),
    # Automation
    "default_interval_minutes": 360,
    "default_max_videos": 10,
    "default_dateafter_days": 90,
    "auto_update_enabled": True,
    "auto_update_time": "04:00",
    "media_scan_after_download": True,
    "media_scan_delay_seconds": 20,
    "auto_sync_enabled": True,
    # Media servers
    "plex_url": "",
    "plex_token": "",
    "plex_sections": [],
    "jellyfin_url": "",
    "jellyfin_api_key": "",
    "jellyfin_enabled": False,
    "jellyfin_sections": [],
    "media_tls_verify": False,
    # Informational
    "last_update_check": "",
    "latest_version": "",
    "last_update_result": None,
    "last_media_scan": "",
    "last_media_scan_result": None,
    "media_health": {},
    "media_health_checked_at": "",
}


def _connect() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(DB_PATH, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=10000")
        conn.execute("PRAGMA foreign_keys=ON")
        _local.conn = conn
    return conn


def query(sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
    return list(_connect().execute(sql, tuple(params)).fetchall())


def query_one(sql: str, params: Iterable[Any] = ()) -> sqlite3.Row | None:
    return _connect().execute(sql, tuple(params)).fetchone()


def execute(sql: str, params: Iterable[Any] = ()) -> int:
    with _write_lock:
        conn = _connect()
        cur = conn.execute(sql, tuple(params))
        conn.commit()
        return cur.lastrowid or cur.rowcount


def executemany(sql: str, seq: Iterable[Iterable[Any]]) -> None:
    with _write_lock:
        conn = _connect()
        conn.executemany(sql, [tuple(row) for row in seq])
        conn.commit()


SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL UNIQUE,
    channel_id TEXT,
    name TEXT,
    handle TEXT,
    thumbnail TEXT,
    description TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    auto_download INTEGER NOT NULL DEFAULT 1,
    schedule_mode TEXT NOT NULL DEFAULT 'interval',
    interval_minutes INTEGER NOT NULL DEFAULT 360,
    cron TEXT,
    max_videos INTEGER NOT NULL DEFAULT 10,
    dateafter_days INTEGER NOT NULL DEFAULT 90,
    naming_template TEXT,
    last_checked TEXT,
    last_error TEXT,
    last_summary TEXT,
    next_check_at TEXT,
    resolve_pending INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS videos (
    video_id TEXT PRIMARY KEY,
    channel_pk INTEGER,
    title TEXT,
    channel_name TEXT,
    upload_date TEXT,
    url TEXT,
    filepath TEXT,
    status TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    video_id TEXT,
    title TEXT,
    channel_name TEXT,
    thumbnail TEXT,
    job_type TEXT NOT NULL DEFAULT 'manual',
    channel_pk INTEGER,
    library_key TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    progress REAL NOT NULL DEFAULT 0,
    downloaded_bytes INTEGER NOT NULL DEFAULT 0,
    total_bytes INTEGER NOT NULL DEFAULT 0,
    speed REAL,
    eta INTEGER,
    filepath TEXT,
    error TEXT,
    log TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, id);
CREATE INDEX IF NOT EXISTS idx_jobs_video ON jobs(video_id);
CREATE INDEX IF NOT EXISTS idx_channels_next ON channels(next_check_at);

CREATE TABLE IF NOT EXISTS archive_videos (
    video_id TEXT PRIMARY KEY,
    title TEXT,
    channel_id TEXT,
    channel_name TEXT,
    upload_date TEXT,
    duration INTEGER,
    view_count INTEGER,
    thumbnail TEXT,
    filepath TEXT,
    in_archive INTEGER NOT NULL DEFAULT 1,
    metadata_status TEXT NOT NULL DEFAULT 'pending',
    metadata_error TEXT,
    metadata_fetched_at TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_archive_channel ON archive_videos(channel_name);
CREATE INDEX IF NOT EXISTS idx_archive_date ON archive_videos(upload_date);
CREATE INDEX IF NOT EXISTS idx_archive_status ON archive_videos(metadata_status);
CREATE INDEX IF NOT EXISTS idx_archive_in ON archive_videos(in_archive);

CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS channel_backlogs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_pk INTEGER NOT NULL,
    mode TEXT NOT NULL,
    count INTEGER,
    after_date TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    total INTEGER NOT NULL DEFAULT 0,
    scanned INTEGER NOT NULL DEFAULT 0,
    queued INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_backlogs_channel ON channel_backlogs(channel_pk, id);
CREATE INDEX IF NOT EXISTS idx_backlogs_status ON channel_backlogs(status);

CREATE TABLE IF NOT EXISTS library_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    video_id TEXT,
    title TEXT,
    channel_name TEXT,
    upload_date TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    mtime_ns INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL,
    thumbnail_path TEXT,
    missing INTEGER NOT NULL DEFAULT 0,
    scanned_at TEXT NOT NULL,
    id_status TEXT NOT NULL DEFAULT 'unidentified',
    id_checked_at TEXT,
    id_confidence REAL,
    id_error TEXT,
    file_duration INTEGER,
    embedded_thumbnail_path TEXT,
    embedded_thumbnail_checked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_library_files_channel ON library_files(channel_name);
CREATE INDEX IF NOT EXISTS idx_library_files_video ON library_files(video_id);
CREATE INDEX IF NOT EXISTS idx_library_files_added ON library_files(added_at);

CREATE TABLE IF NOT EXISTS library_channel_avatars (
    channel_name TEXT PRIMARY KEY,
    channel_id TEXT,
    thumbnail TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_library_channel_avatars_id
    ON library_channel_avatars(channel_id);

CREATE TABLE IF NOT EXISTS video_log (
    video_id TEXT PRIMARY KEY,
    title TEXT,
    upload_date TEXT,
    channel_name TEXT,
    source TEXT NOT NULL DEFAULT 'unknown',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_video_log_date ON video_log(upload_date);
"""


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime | None = None) -> str:
    return (dt or utcnow()).astimezone(timezone.utc).isoformat(timespec="seconds")


def parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _ensure_columns(conn, table: str, columns: list[tuple[str, str]]) -> None:
    existing = {
        row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
    }
    for name, definition in columns:
        if name not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {definition}")


def init_db() -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    with _write_lock:
        conn = _connect()
        conn.executescript(SCHEMA)
        _ensure_columns(
            conn,
            "jobs",
            [
                ("library_key", "library_key TEXT"),
            ],
        )
        _ensure_columns(
            conn,
            "library_files",
            [
                ("id_status", "id_status TEXT NOT NULL DEFAULT 'unidentified'"),
                ("id_checked_at", "id_checked_at TEXT"),
                ("id_confidence", "id_confidence REAL"),
                ("id_error", "id_error TEXT"),
                ("file_duration", "file_duration INTEGER"),
                ("embedded_thumbnail_path", "embedded_thumbnail_path TEXT"),
                (
                    "embedded_thumbnail_checked",
                    "embedded_thumbnail_checked INTEGER NOT NULL DEFAULT 0",
                ),
            ],
        )
        conn.execute(
            "UPDATE library_files SET id_status = 'identified' "
            "WHERE video_id IS NOT NULL AND video_id != '' "
            "AND (id_status IS NULL OR id_status = 'unidentified')"
        )
        conn.commit()
    ensure_default_archive()


def ensure_default_archive() -> None:
    path = get_setting("archive_path", str(ARCHIVE_DEFAULT))
    from pathlib import Path

    try:
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.touch(exist_ok=True)
    except OSError:
        pass


# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------


def get_all_settings() -> dict[str, Any]:
    result = dict(DEFAULT_SETTINGS)
    for row in query("SELECT key, value FROM settings"):
        try:
            result[row["key"]] = json.loads(row["value"])
        except (TypeError, ValueError):
            result[row["key"]] = row["value"]
    return result


def get_setting(key: str, default: Any = None) -> Any:
    row = query_one("SELECT value FROM settings WHERE key = ?", (key,))
    if row is None:
        return DEFAULT_SETTINGS.get(key, default)
    try:
        return json.loads(row["value"])
    except (TypeError, ValueError):
        return row["value"]


def get_meta(key: str, default: Any = None) -> Any:
    row = query_one("SELECT value FROM meta WHERE key = ?", (key,))
    if row is None:
        return default
    try:
        return json.loads(row["value"])
    except (TypeError, ValueError):
        return row["value"]


def set_meta(values: dict[str, Any]) -> None:
    rows = [(key, json.dumps(value)) for key, value in values.items()]
    with _write_lock:
        conn = _connect()
        conn.executemany(
            "INSERT INTO meta(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            rows,
        )
        conn.commit()


def set_settings(values: dict[str, Any]) -> dict[str, Any]:
    rows = [(key, json.dumps(value)) for key, value in values.items()]
    with _write_lock:
        conn = _connect()
        conn.executemany(
            "INSERT INTO settings(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            rows,
        )
        conn.commit()
    return get_all_settings()


def backup_database(target: Path) -> None:
    """Write a consistent snapshot of the live database to target."""
    with _write_lock:
        source = _connect()
        destination = sqlite3.connect(str(target))
        try:
            source.backup(destination)
            destination.commit()
        finally:
            destination.close()


def restore_database(source: Path) -> None:
    """Replace the live database contents with a validated backup database."""
    incoming = sqlite3.connect(str(source))
    try:
        integrity = incoming.execute("PRAGMA integrity_check").fetchone()
        if not integrity or integrity[0] != "ok":
            raise ValueError("The backup database failed SQLite integrity checks")
        tables = {
            row[0]
            for row in incoming.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).fetchall()
        }
        required = {
            "settings",
            "channels",
            "videos",
            "jobs",
            "archive_videos",
            "meta",
            "library_files",
        }
        missing = sorted(required - tables)
        if missing:
            raise ValueError(
                "The backup database is missing required tables: "
                + ", ".join(missing)
            )
        with _write_lock:
            live = _connect()
            live.commit()
            incoming.backup(live)
            live.commit()
            try:
                live.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            except sqlite3.Error:
                pass
    finally:
        incoming.close()


# ---------------------------------------------------------------------------
# Channels
# ---------------------------------------------------------------------------


def list_channels() -> list[dict[str, Any]]:
    return [dict(row) for row in query("SELECT * FROM channels ORDER BY name COLLATE NOCASE, id")]


def get_channel(channel_pk: int) -> dict[str, Any] | None:
    row = query_one("SELECT * FROM channels WHERE id = ?", (channel_pk,))
    return dict(row) if row else None


def find_channel_by_url(url: str) -> dict[str, Any] | None:
    row = query_one("SELECT * FROM channels WHERE url = ?", (url,))
    return dict(row) if row else None


def add_channel(
    *,
    url: str,
    name: str | None,
    channel_id: str | None = None,
    handle: str | None = None,
    thumbnail: str | None = None,
    description: str | None = None,
    auto_download: bool = True,
    settings: dict[str, Any] | None = None,
    resolve_pending: bool = False,
    next_check_at: str | None = None,
) -> int:
    settings = settings or get_all_settings()
    now = iso()
    return execute(
        """
        INSERT INTO channels (
            url, channel_id, name, handle, thumbnail, description,
            enabled, auto_download, schedule_mode, interval_minutes, cron,
            max_videos, dateafter_days, naming_template,
            next_check_at, resolve_pending, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'interval', ?, NULL, ?, ?, NULL, ?, ?, ?)
        """,
        (
            url,
            channel_id,
            name or url,
            handle,
            thumbnail,
            description,
            1 if auto_download else 0,
            int(settings.get("default_interval_minutes", 360)),
            int(settings.get("default_max_videos", 10)),
            int(settings.get("default_dateafter_days", 90)),
            next_check_at,
            1 if resolve_pending else 0,
            now,
        ),
    )


def update_channel(channel_pk: int, values: dict[str, Any]) -> None:
    if not values:
        return
    allowed = {
        "url",
        "channel_id",
        "name",
        "handle",
        "thumbnail",
        "description",
        "enabled",
        "auto_download",
        "schedule_mode",
        "interval_minutes",
        "cron",
        "max_videos",
        "dateafter_days",
        "naming_template",
        "last_checked",
        "last_error",
        "last_summary",
        "next_check_at",
        "resolve_pending",
    }
    fields = [key for key in values if key in allowed]
    if not fields:
        return
    assignments = ", ".join(f"{field} = ?" for field in fields)
    params = [values[field] for field in fields]
    params.append(channel_pk)
    execute(f"UPDATE channels SET {assignments} WHERE id = ?", params)


def delete_channel(channel_pk: int) -> None:
    execute("DELETE FROM channels WHERE id = ?", (channel_pk,))
    execute("DELETE FROM channel_backlogs WHERE channel_pk = ?", (channel_pk,))


def channels_due(now: str | None = None) -> list[dict[str, Any]]:
    now = now or iso()
    rows = query(
        """
        SELECT * FROM channels
        WHERE enabled = 1 AND auto_download = 1
          AND schedule_mode != 'manual'
          AND next_check_at IS NOT NULL AND next_check_at <= ?
        ORDER BY next_check_at
        """,
        (now,),
    )
    return [dict(row) for row in rows]


# ---------------------------------------------------------------------------
# Jobs
# ---------------------------------------------------------------------------


def add_job(
    *,
    url: str,
    video_id: str | None = None,
    title: str | None = None,
    channel_name: str | None = None,
    thumbnail: str | None = None,
    job_type: str = "manual",
    channel_pk: int | None = None,
    library_key: str | None = None,
) -> int:
    return execute(
        """
        INSERT INTO jobs (
            url, video_id, title, channel_name, thumbnail,
            job_type, channel_pk, library_key, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)
        """,
        (url, video_id, title, channel_name, thumbnail, job_type, channel_pk, library_key, iso()),
    )


def get_job(job_id: int) -> dict[str, Any] | None:
    row = query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    return dict(row) if row else None


def list_jobs(status: str | None = None, limit: int = 300) -> list[dict[str, Any]]:
    if status and status != "all":
        statuses = [s.strip() for s in status.split(",") if s.strip()]
        placeholders = ",".join("?" for _ in statuses)
        rows = query(
            f"SELECT * FROM jobs WHERE status IN ({placeholders}) ORDER BY id DESC LIMIT ?",
            (*statuses, limit),
        )
    else:
        rows = query("SELECT * FROM jobs ORDER BY id DESC LIMIT ?", (limit,))
    return [dict(row) for row in rows]


def list_jobs_queue(limit_finished: int = 300) -> list[dict[str, Any]]:
    """All active jobs followed by recent finished jobs.

    Active jobs are never truncated: a large backlog queue must still show the
    running download and every waiting item, even when history is long.
    """
    active = query(
        "SELECT * FROM jobs WHERE status IN ('queued', 'running') "
        "ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, id ASC"
    )
    finished = query(
        "SELECT * FROM jobs WHERE status IN ('completed', 'failed', 'cancelled') "
        "ORDER BY id DESC LIMIT ?",
        (max(0, int(limit_finished)),),
    )
    return [dict(row) for row in active] + [dict(row) for row in finished]


def queued_jobs(limit: int) -> list[dict[str, Any]]:
    rows = query("SELECT * FROM jobs WHERE status = 'queued' ORDER BY id LIMIT ?", (limit,))
    return [dict(row) for row in rows]


def update_job(job_id: int, values: dict[str, Any]) -> None:
    if not values:
        return
    allowed = {
        "video_id",
        "title",
        "channel_name",
        "thumbnail",
        "status",
        "progress",
        "downloaded_bytes",
        "total_bytes",
        "speed",
        "eta",
        "filepath",
        "error",
        "log",
        "started_at",
        "finished_at",
    }
    fields = [key for key in values if key in allowed]
    if not fields:
        return
    assignments = ", ".join(f"{field} = ?" for field in fields)
    params = [values[field] for field in fields]
    params.append(job_id)
    execute(f"UPDATE jobs SET {assignments} WHERE id = ?", params)


def jobs_for_video(video_id: str) -> list[dict[str, Any]]:
    return [
        dict(row)
        for row in query(
            "SELECT * FROM jobs WHERE video_id = ? ORDER BY id DESC", (video_id,)
        )
    ]


def job_exists_for_video(video_id: str) -> bool:
    row = query_one(
        "SELECT id FROM jobs WHERE video_id = ? AND status IN ('queued','running') LIMIT 1",
        (video_id,),
    )
    return row is not None


def find_active_job(
    video_id: str | None = None,
    url: str | None = None,
    exclude_id: int | None = None,
) -> dict[str, Any] | None:
    """Return a queued/running job for the same video, if one exists."""
    if video_id and url:
        clause = "(video_id = ? OR url = ?)"
        params: list[Any] = [video_id, url]
    elif video_id:
        clause = "video_id = ?"
        params = [video_id]
    elif url:
        clause = "url = ?"
        params = [url]
    else:
        return None
    if exclude_id is not None:
        clause = f"({clause}) AND id != ?"
        params.append(exclude_id)
    row = query_one(
        f"SELECT * FROM jobs WHERE status IN ('queued', 'running') AND {clause} "
        "ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, id LIMIT 1",
        params,
    )
    return dict(row) if row else None


def newest_job_for_video(
    video_id: str | None = None, url: str | None = None
) -> dict[str, Any] | None:
    if video_id and url:
        clause = "(video_id = ? OR url = ?)"
        params: list[Any] = [video_id, url]
    elif video_id:
        clause = "video_id = ?"
        params = [video_id]
    elif url:
        clause = "url = ?"
        params = [url]
    else:
        return None
    row = query_one(
        f"SELECT * FROM jobs WHERE {clause} ORDER BY id DESC LIMIT 1", params
    )
    return dict(row) if row else None


def delete_duplicate_jobs(
    video_id: str | None, url: str | None, keep_id: int
) -> int:
    """Delete every other job row for the same video, of any status."""
    if video_id and url:
        clause = "(video_id = ? OR url = ?)"
        params: list[Any] = [video_id, url]
    elif video_id:
        clause = "video_id = ?"
        params = [video_id]
    elif url:
        clause = "url = ?"
        params = [url]
    else:
        return 0
    cur = _connect().execute(
        f"DELETE FROM jobs WHERE id != ? AND {clause}", (keep_id, *params)
    )
    _connect().commit()
    return cur.rowcount


def reset_job_for_retry(job_id: int) -> None:
    """Reuse an existing job row instead of creating a duplicate."""
    execute(
        """
        UPDATE jobs SET
            status = 'queued',
            progress = 0,
            downloaded_bytes = 0,
            total_bytes = 0,
            speed = NULL,
            eta = NULL,
            filepath = NULL,
            error = NULL,
            log = NULL,
            started_at = NULL,
            finished_at = NULL
        WHERE id = ?
        """,
        (job_id,),
    )


def delete_retry_duplicates(
    video_id: str | None, url: str | None, keep_id: int
) -> int:
    """Remove older failed/cancelled attempts for the same video."""
    if video_id and url:
        clause = "(video_id = ? OR url = ?)"
        params: list[Any] = [video_id, url]
    elif video_id:
        clause = "video_id = ?"
        params = [video_id]
    elif url:
        clause = "url = ?"
        params = [url]
    else:
        return 0
    cur = _connect().execute(
        f"DELETE FROM jobs WHERE status IN ('failed', 'cancelled') "
        f"AND id != ? AND {clause}",
        (keep_id, *params),
    )
    _connect().commit()
    return cur.rowcount


def delete_job(job_id: int) -> None:
    execute("DELETE FROM jobs WHERE id = ?", (job_id,))


def clear_finished_jobs() -> int:
    cur = _connect().execute(
        "DELETE FROM jobs WHERE status IN ('completed','failed','cancelled')"
    )
    _connect().commit()
    return cur.rowcount


def job_counts() -> dict[str, int]:
    rows = query("SELECT status, COUNT(*) AS n FROM jobs GROUP BY status")
    counts = {"queued": 0, "running": 0, "completed": 0, "failed": 0, "cancelled": 0}
    for row in rows:
        counts[row["status"]] = row["n"]
    return counts


def backfill_job_filepaths() -> int:
    """Fill missing completed file paths from the video/archive indexes."""
    cur = _connect().execute(
        """
        UPDATE jobs SET filepath = COALESCE(
            (
                SELECT filepath FROM archive_videos av
                WHERE av.video_id = jobs.video_id
                  AND av.filepath IS NOT NULL AND av.filepath != ''
                LIMIT 1
            ),
            (
                SELECT filepath FROM videos v
                WHERE v.video_id = jobs.video_id
                  AND v.filepath IS NOT NULL AND v.filepath != ''
                LIMIT 1
            )
        )
        WHERE status = 'completed'
          AND video_id IS NOT NULL
          AND (filepath IS NULL OR filepath = '')
          AND COALESCE(
                (
                    SELECT filepath FROM archive_videos av
                    WHERE av.video_id = jobs.video_id
                      AND av.filepath IS NOT NULL AND av.filepath != ''
                    LIMIT 1
                ),
                (
                    SELECT filepath FROM videos v
                    WHERE v.video_id = jobs.video_id
                      AND v.filepath IS NOT NULL AND v.filepath != ''
                    LIMIT 1
                )
              ) IS NOT NULL
        """
    )
    _connect().commit()
    return cur.rowcount


def backfill_video_filepaths() -> int:
    """Fill missing video paths from the archive index."""
    cur = _connect().execute(
        """
        UPDATE videos SET filepath = (
            SELECT filepath FROM archive_videos av
            WHERE av.video_id = videos.video_id
              AND av.filepath IS NOT NULL AND av.filepath != ''
            LIMIT 1
        )
        WHERE (filepath IS NULL OR filepath = '')
          AND EXISTS (
            SELECT 1 FROM archive_videos av
            WHERE av.video_id = videos.video_id
              AND av.filepath IS NOT NULL AND av.filepath != ''
          )
        """
    )
    _connect().commit()
    return cur.rowcount


def delete_video(video_id: str) -> None:
    execute("DELETE FROM videos WHERE video_id = ?", (video_id,))


_LIBRARY_FILE_UPSERT = """
INSERT INTO library_files (
    path, video_id, title, channel_name, upload_date, size, mtime_ns,
    added_at, thumbnail_path, missing, scanned_at, file_duration
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
ON CONFLICT(path) DO UPDATE SET
    video_id = COALESCE(excluded.video_id, library_files.video_id),
    title = excluded.title,
    channel_name = excluded.channel_name,
    upload_date = COALESCE(
        NULLIF(excluded.upload_date, ''), library_files.upload_date
    ),
    size = excluded.size,
    added_at = excluded.added_at,
    thumbnail_path = excluded.thumbnail_path,
    missing = 0,
    scanned_at = excluded.scanned_at,
    file_duration = CASE
        WHEN library_files.mtime_ns = excluded.mtime_ns
            THEN COALESCE(library_files.file_duration, excluded.file_duration)
        ELSE excluded.file_duration
    END,
    embedded_thumbnail_path = CASE
        WHEN library_files.mtime_ns = excluded.mtime_ns
            THEN library_files.embedded_thumbnail_path
        ELSE NULL
    END,
    embedded_thumbnail_checked = CASE
        WHEN library_files.mtime_ns = excluded.mtime_ns
            THEN library_files.embedded_thumbnail_checked
        ELSE 0
    END,
    mtime_ns = excluded.mtime_ns,
    id_status = CASE
        WHEN excluded.video_id IS NOT NULL THEN 'identified'
        ELSE library_files.id_status
    END
"""


def replace_library_files(rows: list[tuple], seen_paths: list[str]) -> None:
    """Upsert the filesystem library cache and drop files that no longer exist."""
    with _write_lock:
        conn = _connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            if rows:
                conn.executemany(_LIBRARY_FILE_UPSERT, rows)
            conn.execute("DROP TABLE IF EXISTS _seen_library_paths")
            conn.execute("CREATE TEMP TABLE _seen_library_paths (path TEXT PRIMARY KEY)")
            conn.executemany(
                "INSERT OR IGNORE INTO _seen_library_paths(path) VALUES (?)",
                [(path,) for path in seen_paths],
            )
            conn.execute(
                "DELETE FROM library_files WHERE path NOT IN "
                "(SELECT path FROM _seen_library_paths)"
            )
            conn.execute("DROP TABLE _seen_library_paths")
            conn.commit()
        except Exception:
            conn.rollback()
            raise


def upsert_library_file(row: tuple) -> None:
    execute(_LIBRARY_FILE_UPSERT, row)


def library_file(file_id: int) -> dict[str, Any] | None:
    row = query_one("SELECT * FROM library_files WHERE id = ?", (file_id,))
    return dict(row) if row else None


def library_file_by_video(video_id: str) -> dict[str, Any] | None:
    row = query_one(
        "SELECT * FROM library_files WHERE video_id = ? ORDER BY id LIMIT 1",
        (video_id,),
    )
    return dict(row) if row else None


def library_channel_avatar(channel_name: str) -> dict[str, Any] | None:
    row = query_one(
        "SELECT * FROM library_channel_avatars WHERE channel_name = ?",
        (channel_name,),
    )
    return dict(row) if row else None


def library_channel_avatar_map() -> dict[str, str]:
    return {
        row["channel_name"]: row["thumbnail"]
        for row in query(
            "SELECT channel_name, thumbnail FROM library_channel_avatars"
        )
        if row["thumbnail"]
    }


def set_library_channel_avatar(
    channel_name: str, channel_id: str | None, thumbnail: str
) -> None:
    execute(
        """
        INSERT INTO library_channel_avatars
            (channel_name, channel_id, thumbnail, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(channel_name) DO UPDATE SET
            channel_id = COALESCE(excluded.channel_id,
                                  library_channel_avatars.channel_id),
            thumbnail = excluded.thumbnail,
            updated_at = excluded.updated_at
        """,
        (channel_name, channel_id, thumbnail, iso()),
    )


def upsert_video_log(
    video_id: str,
    *,
    title: str | None = None,
    upload_date: str | None = None,
    channel_name: str | None = None,
    source: str = "unknown",
) -> None:
    if not video_id:
        return
    now = iso()
    execute(
        """
        INSERT INTO video_log (
            video_id, title, upload_date, channel_name, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(video_id) DO UPDATE SET
            title = COALESCE(NULLIF(excluded.title, ''), video_log.title),
            upload_date = COALESCE(
                NULLIF(excluded.upload_date, ''), video_log.upload_date
            ),
            channel_name = COALESCE(
                NULLIF(excluded.channel_name, ''), video_log.channel_name
            ),
            source = CASE
                WHEN excluded.title IS NOT NULL AND excluded.upload_date IS NOT NULL
                    THEN excluded.source
                ELSE video_log.source
            END,
            updated_at = excluded.updated_at
        """,
        (video_id, title, upload_date, channel_name, source, now, now),
    )


def backfill_video_log() -> int:
    now = iso()
    conn = _connect()
    try:
        conn.execute(
            """
            INSERT INTO video_log (
                video_id, title, upload_date, channel_name, source,
                created_at, updated_at
            )
            SELECT
                v.video_id,
                COALESCE(NULLIF(a.title, ''), NULLIF(v.title, '')),
                COALESCE(NULLIF(a.upload_date, ''), NULLIF(v.upload_date, '')),
                COALESCE(NULLIF(a.channel_name, ''), NULLIF(v.channel_name, '')),
                'backfill', ?, ?
            FROM videos v
            LEFT JOIN archive_videos a ON a.video_id = v.video_id
            WHERE v.video_id IS NOT NULL AND v.video_id != ''
            ON CONFLICT(video_id) DO UPDATE SET
                title = COALESCE(video_log.title, excluded.title),
                upload_date = COALESCE(video_log.upload_date, excluded.upload_date),
                channel_name = COALESCE(
                    video_log.channel_name, excluded.channel_name
                ),
                updated_at = excluded.updated_at
            """,
            (now, now),
        )
        cur = conn.execute(
            """
            INSERT INTO video_log (
                video_id, title, upload_date, channel_name, source,
                created_at, updated_at
            )
            SELECT
                lf.video_id, lf.title, lf.upload_date, lf.channel_name,
                'library', ?, ?
            FROM library_files lf
            WHERE lf.video_id IS NOT NULL AND lf.video_id != ''
              AND lf.video_id != 'no ID'
            ON CONFLICT(video_id) DO UPDATE SET
                title = COALESCE(video_log.title, excluded.title),
                upload_date = COALESCE(video_log.upload_date, excluded.upload_date),
                channel_name = COALESCE(
                    video_log.channel_name, excluded.channel_name
                ),
                updated_at = excluded.updated_at
            """,
            (now, now),
        )
        conn.commit()
        return cur.rowcount
    except Exception:
        conn.rollback()
        raise


def video_log_stats() -> dict:
    row = query_one(
        "SELECT COUNT(*) AS total, "
        "SUM(CASE WHEN upload_date IS NOT NULL AND upload_date != '' THEN 1 ELSE 0 END) "
        "AS dated FROM video_log"
    )
    return {
        "total": row["total"] if row else 0,
        "dated": row["dated"] if row else 0,
    }


def video_log_entries(limit: int = 200) -> list[dict]:
    return [
        dict(row)
        for row in query(
            "SELECT * FROM video_log ORDER BY updated_at DESC LIMIT ?",
            (max(1, min(int(limit or 200), 2000)),),
        )
    ]


def dedupe_jobs() -> int:
    """Keep exactly one job row per video.

    Preference order: running, queued, completed, then failed/cancelled.
    Within the same status the newest row wins.
    """
    rows = query(
        "SELECT id, video_id, url, status FROM jobs ORDER BY id DESC"
    )
    rank = {
        "running": 4,
        "queued": 3,
        "completed": 2,
        "failed": 1,
        "cancelled": 1,
    }
    keep: dict[str, sqlite3.Row] = {}
    delete_ids: list[int] = []
    for row in rows:
        key = row["video_id"] or (f"url:{row['url']}" if row["url"] else None)
        if not key:
            continue
        current = keep.get(key)
        if current is None:
            keep[key] = row
        elif rank.get(row["status"], 0) > rank.get(current["status"], 0):
            delete_ids.append(current["id"])
            keep[key] = row
        else:
            delete_ids.append(row["id"])
    if not delete_ids:
        return 0
    conn = _connect()
    try:
        removed = 0
        for start in range(0, len(delete_ids), 500):
            chunk = delete_ids[start : start + 500]
            placeholders = ",".join("?" for _ in chunk)
            cur = conn.execute(
                f"DELETE FROM jobs WHERE id IN ({placeholders})", chunk
            )
            removed += cur.rowcount
        conn.commit()
        return removed
    except Exception:
        conn.rollback()
        raise


# ---------------------------------------------------------------------------
# Videos
# ---------------------------------------------------------------------------


def record_video(
    *,
    video_id: str,
    channel_pk: int | None,
    title: str | None,
    channel_name: str | None,
    upload_date: str | None,
    url: str,
    filepath: str | None,
    status: str = "downloaded",
) -> None:
    execute(
        """
        INSERT INTO videos (
            video_id, channel_pk, title, channel_name, upload_date,
            url, filepath, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(video_id) DO UPDATE SET
            title = excluded.title,
            channel_name = excluded.channel_name,
            upload_date = excluded.upload_date,
            filepath = excluded.filepath,
            status = excluded.status
        """,
        (video_id, channel_pk, title, channel_name, upload_date, url, filepath, status, iso()),
    )


def video_known(video_id: str) -> bool:
    row = query_one("SELECT video_id FROM videos WHERE video_id = ?", (video_id,))
    return row is not None


# ---------------------------------------------------------------------------
# Archive index
# ---------------------------------------------------------------------------

_ARCHIVE_UPSERT = """
INSERT INTO archive_videos (
    video_id, title, channel_id, channel_name, upload_date, duration,
    view_count, thumbnail, filepath, in_archive, metadata_status,
    metadata_error, metadata_fetched_at, first_seen_at, last_seen_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
ON CONFLICT(video_id) DO UPDATE SET
    in_archive = 1,
    last_seen_at = excluded.last_seen_at,
    title = COALESCE(archive_videos.title, excluded.title),
    channel_id = COALESCE(archive_videos.channel_id, excluded.channel_id),
    channel_name = COALESCE(archive_videos.channel_name, excluded.channel_name),
    upload_date = COALESCE(archive_videos.upload_date, excluded.upload_date),
    duration = COALESCE(archive_videos.duration, excluded.duration),
    view_count = COALESCE(archive_videos.view_count, excluded.view_count),
    thumbnail = COALESCE(archive_videos.thumbnail, excluded.thumbnail),
    filepath = COALESCE(archive_videos.filepath, excluded.filepath),
    metadata_status = CASE
        WHEN excluded.metadata_status = 'ok' THEN 'ok'
        WHEN archive_videos.metadata_status IN ('ok', 'failed')
            THEN archive_videos.metadata_status
        ELSE excluded.metadata_status
    END,
    metadata_error = CASE
        WHEN excluded.metadata_status = 'ok' THEN NULL
        WHEN archive_videos.metadata_status IN ('ok', 'failed')
            THEN archive_videos.metadata_error
        ELSE excluded.metadata_error
    END,
    metadata_fetched_at = COALESCE(
        archive_videos.metadata_fetched_at, excluded.metadata_fetched_at
    )
"""


def replace_archive_cache(rows: list[tuple], signature: str) -> None:
    """Replace the in-archive view in one transaction and store the file signature."""
    with _write_lock:
        conn = _connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("UPDATE archive_videos SET in_archive = 0")
            if rows:
                conn.executemany(_ARCHIVE_UPSERT, rows)
            conn.execute(
                "INSERT INTO meta(key, value) VALUES('archive_signature', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (json.dumps(signature),),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise


def update_archive_metadata_bulk(rows: list[tuple]) -> None:
    """rows: video_id,title,channel_id,channel_name,upload_date,duration,
    view_count,thumbnail,filepath,status,error,fetched_at."""
    if not rows:
        return
    sql = """
    UPDATE archive_videos SET
        title = COALESCE(?, title),
        channel_id = COALESCE(?, channel_id),
        channel_name = COALESCE(?, channel_name),
        upload_date = COALESCE(?, upload_date),
        duration = COALESCE(?, duration),
        view_count = COALESCE(?, view_count),
        thumbnail = COALESCE(?, thumbnail),
        filepath = COALESCE(?, filepath),
        metadata_status = ?,
        metadata_error = ?,
        metadata_fetched_at = ?
    WHERE video_id = ?
    """
    with _write_lock:
        conn = _connect()
        conn.executemany(
            sql,
            [
                (
                    row[1],
                    row[2],
                    row[3],
                    row[4],
                    row[5],
                    row[6],
                    row[7],
                    row[8],
                    row[9],
                    row[10],
                    row[11],
                    row[0],
                )
                for row in rows
            ],
        )
        conn.commit()


def record_archive_metadata(
    *,
    video_id: str,
    title: str | None = None,
    channel_name: str | None = None,
    upload_date: str | None = None,
    filepath: str | None = None,
    thumbnail: str | None = None,
) -> None:
    now = iso()
    execute(
        """
        INSERT INTO archive_videos (
            video_id, title, channel_name, upload_date, thumbnail, filepath,
            in_archive, metadata_status, metadata_fetched_at, first_seen_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, 'ok', ?, ?, ?)
        ON CONFLICT(video_id) DO UPDATE SET
            in_archive = 1,
            title = COALESCE(excluded.title, archive_videos.title),
            channel_name = COALESCE(excluded.channel_name, archive_videos.channel_name),
            upload_date = COALESCE(excluded.upload_date, archive_videos.upload_date),
            thumbnail = COALESCE(excluded.thumbnail, archive_videos.thumbnail),
            filepath = COALESCE(excluded.filepath, archive_videos.filepath),
            metadata_status = 'ok',
            metadata_error = NULL,
            metadata_fetched_at = excluded.metadata_fetched_at,
            last_seen_at = excluded.last_seen_at
        """,
        (video_id, title, channel_name, upload_date, thumbnail, filepath, now, now, now),
    )


def cache_video_metadata(
    *,
    video_id: str,
    title: str | None = None,
    channel_id: str | None = None,
    channel_name: str | None = None,
    upload_date: str | None = None,
    duration: int | None = None,
    view_count: int | None = None,
    thumbnail: str | None = None,
    filepath: str | None = None,
) -> None:
    """Cache metadata for a video without changing its archive membership."""
    now = iso()
    execute(
        """
        INSERT INTO archive_videos (
            video_id, title, channel_id, channel_name, upload_date, duration,
            view_count, thumbnail, filepath, in_archive, metadata_status,
            metadata_error, metadata_fetched_at, first_seen_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'ok', NULL, ?, ?, ?)
        ON CONFLICT(video_id) DO UPDATE SET
            title = COALESCE(excluded.title, archive_videos.title),
            channel_id = COALESCE(excluded.channel_id, archive_videos.channel_id),
            channel_name = COALESCE(excluded.channel_name, archive_videos.channel_name),
            upload_date = COALESCE(excluded.upload_date, archive_videos.upload_date),
            duration = COALESCE(excluded.duration, archive_videos.duration),
            view_count = COALESCE(excluded.view_count, archive_videos.view_count),
            thumbnail = COALESCE(excluded.thumbnail, archive_videos.thumbnail),
            filepath = COALESCE(excluded.filepath, archive_videos.filepath),
            metadata_status = 'ok',
            metadata_error = NULL,
            metadata_fetched_at = excluded.metadata_fetched_at,
            last_seen_at = excluded.last_seen_at
        """,
        (
            video_id,
            title,
            channel_id,
            channel_name,
            upload_date,
            duration,
            view_count,
            thumbnail,
            filepath,
            now,
            now,
            now,
        ),
    )


def mark_archive_removed(video_ids: list[str]) -> None:
    ids = [str(video_id) for video_id in video_ids if video_id]
    for start in range(0, len(ids), 500):
        chunk = ids[start : start + 500]
        if not chunk:
            continue
        placeholders = ",".join("?" for _ in chunk)
        execute(
            f"UPDATE archive_videos SET in_archive = 0 "
            f"WHERE video_id IN ({placeholders})",
            chunk,
        )


def reset_failed_archive_metadata() -> int:
    cur = _connect().execute(
        "UPDATE archive_videos SET metadata_status = 'pending', metadata_error = NULL "
        "WHERE in_archive = 1 AND metadata_status = 'failed'"
    )
    _connect().commit()
    return cur.rowcount


def archive_stats() -> dict:
    row = query_one(
        """
        SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN metadata_status = 'ok' THEN 1 ELSE 0 END) AS indexed,
            SUM(CASE WHEN metadata_status = 'pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN metadata_status = 'failed' THEN 1 ELSE 0 END) AS failed,
            COUNT(DISTINCT CASE WHEN channel_name IS NOT NULL THEN channel_name END) AS channels
        FROM archive_videos WHERE in_archive = 1
        """
    )
    stats = dict(row) if row else {}
    return {
        "total": stats.get("total") or 0,
        "indexed": stats.get("indexed") or 0,
        "pending": stats.get("pending") or 0,
        "failed": stats.get("failed") or 0,
        "channels": stats.get("channels") or 0,
        "last_sync": get_meta("archive_last_sync", ""),
    }


def archive_channels() -> list[dict]:
    return [
        {"name": row["channel_name"], "count": row["n"]}
        for row in query(
            """
            SELECT channel_name, COUNT(*) AS n
            FROM archive_videos
            WHERE in_archive = 1 AND channel_name IS NOT NULL AND channel_name != ''
            GROUP BY channel_name
            ORDER BY channel_name COLLATE NOCASE
            """
        )
    ]


def archive_video(video_id: str) -> dict | None:
    row = query_one(
        "SELECT * FROM archive_videos WHERE video_id = ?", (video_id,)
    )
    return dict(row) if row else None


# ---------------------------------------------------------------------------
# Initial channel backlogs
# ---------------------------------------------------------------------------


def create_backlog(
    channel_pk: int,
    mode: str,
    count: int | None = None,
    after_date: str | None = None,
) -> int:
    return execute(
        """
        INSERT INTO channel_backlogs
            (channel_pk, mode, count, after_date, status, created_at)
        VALUES (?, ?, ?, ?, 'queued', ?)
        """,
        (channel_pk, mode, count, after_date, iso()),
    )


def get_backlog(backlog_id: int) -> dict | None:
    row = query_one("SELECT * FROM channel_backlogs WHERE id = ?", (backlog_id,))
    return dict(row) if row else None


def update_backlog(backlog_id: int, values: dict[str, Any]) -> None:
    allowed = {
        "status",
        "total",
        "scanned",
        "queued",
        "skipped",
        "failed",
        "error",
        "started_at",
        "finished_at",
    }
    fields = [key for key in values if key in allowed]
    if not fields:
        return
    assignments = ", ".join(f"{field} = ?" for field in fields)
    params = [values[field] for field in fields]
    params.append(backlog_id)
    execute(f"UPDATE channel_backlogs SET {assignments} WHERE id = ?", params)


def latest_backlog(channel_pk: int) -> dict | None:
    row = query_one(
        "SELECT * FROM channel_backlogs WHERE channel_pk = ? ORDER BY id DESC LIMIT 1",
        (channel_pk,),
    )
    return dict(row) if row else None


def active_backlog(channel_pk: int) -> bool:
    row = query_one(
        "SELECT id FROM channel_backlogs WHERE channel_pk = ? "
        "AND status IN ('queued', 'listing', 'running') LIMIT 1",
        (channel_pk,),
    )
    return row is not None


def latest_backlogs_map() -> dict[int, dict]:
    result: dict[int, dict] = {}
    for row in query(
        "SELECT * FROM channel_backlogs ORDER BY id DESC"
    ):
        result.setdefault(row["channel_pk"], dict(row))
    return result
