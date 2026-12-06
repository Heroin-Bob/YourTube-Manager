"""Persistent archive index and one-time metadata enrichment."""

from __future__ import annotations

import json
import logging
import os
import random
import re
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

import httpx

from . import db, youtube
from .config import USER_AGENT

log = logging.getLogger(__name__)

_ARCHIVE_FILE_LOCK = threading.RLock()
_SORT_MAP = {
    "date_desc": "(upload_date IS NULL), upload_date DESC, video_id",
    "date_asc": "(upload_date IS NULL), upload_date ASC, video_id",
    "creator_asc": "(channel_name IS NULL), channel_name COLLATE NOCASE ASC, upload_date DESC",
    "creator_desc": "(channel_name IS NULL), channel_name COLLATE NOCASE DESC, upload_date DESC",
    "title_asc": "(title IS NULL), title COLLATE NOCASE ASC, video_id",
    "recent": "first_seen_at DESC, video_id",
    "id_asc": "video_id ASC",
}


def _clean(value) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _upload_date(value: str | None) -> str | None:
    if not value:
        return None
    text = str(value).strip()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return parsed.strftime("%Y%m%d")
    except (ValueError, TypeError):
        return None


def duration_text(seconds) -> str:
    try:
        value = int(seconds)
    except (TypeError, ValueError):
        return ""
    if value <= 0:
        return ""
    hours, rem = divmod(value, 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"


class ArchiveManager:
    def __init__(self):
        self.indexer = ArchiveIndexer()

    def sync(self, force: bool = False) -> dict:
        settings = db.get_all_settings()
        path = Path(str(settings.get("archive_path") or ""))
        if not path:
            return db.archive_stats()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch(exist_ok=True)
            stat = path.stat()
        except OSError:
            return db.archive_stats()
        signature = f"{stat.st_mtime_ns}:{stat.st_size}"
        stats = db.archive_stats()
        if (
            not force
            and db.get_meta("archive_signature") == signature
            and stats["total"] > 0
        ):
            return stats

        ids: list[str] = []
        seen: set[str] = set()
        try:
            with path.open("r", encoding="utf-8", errors="ignore") as handle:
                for line in handle:
                    line = line.strip()
                    if not line or line.startswith("#"):
                        continue
                    parts = line.split()
                    if not parts:
                        continue
                    video_id = parts[-1]
                    if video_id and video_id not in seen:
                        seen.add(video_id)
                        ids.append(video_id)
        except OSError as exc:
            log.warning("Could not read archive file: %s", exc)
            return stats

        video_rows = {
            row["video_id"]: row
            for row in db.query(
                "SELECT video_id, title, channel_name, upload_date, filepath "
                "FROM videos"
            )
        }
        now = db.iso()
        rows: list[tuple] = []
        for video_id in ids:
            known = video_rows.get(video_id)
            title = _clean(known["title"]) if known else None
            channel = _clean(known["channel_name"]) if known else None
            upload_date = _clean(known["upload_date"]) if known else None
            filepath = _clean(known["filepath"]) if known else None
            status = "ok" if title else "pending"
            fetched_at = now if status == "ok" else None
            rows.append(
                (
                    video_id,
                    title,
                    None,
                    channel,
                    upload_date,
                    None,
                    None,
                    None,
                    filepath,
                    status,
                    None,
                    fetched_at,
                    now,
                    now,
                )
            )
        db.replace_archive_cache(rows, signature)
        db.set_meta({"archive_last_sync": now})
        return db.archive_stats()

    def list_entries(
        self,
        *,
        query: str = "",
        channel: str = "",
        sort: str = "date_desc",
        offset: int = 0,
        limit: int = 50,
        include_ids: bool = False,
    ) -> dict:
        where = ["in_archive = 1"]
        params: list = []
        query = (query or "").strip()
        channel = (channel or "").strip()
        if query:
            like = f"%{query}%"
            where.append(
                "(video_id LIKE ? OR title LIKE ? OR channel_name LIKE ?)"
            )
            params.extend([like, like, like])
        if channel:
            where.append("channel_name = ?")
            params.append(channel)
        clause = " AND ".join(where)
        order = _SORT_MAP.get(sort, _SORT_MAP["date_desc"])
        offset = max(0, int(offset or 0))
        limit = max(1, min(int(limit or 50), 250))
        total = db.query_one(
            f"SELECT COUNT(*) AS n FROM archive_videos WHERE {clause}", params
        )
        matched = total["n"] if total else 0
        rows = db.query(
            f"SELECT * FROM archive_videos WHERE {clause} "
            f"ORDER BY {order} LIMIT ? OFFSET ?",
            (*params, limit, offset),
        )
        matching_ids = []
        if include_ids:
            matching_ids = [
                row["video_id"]
                for row in db.query(
                    f"SELECT video_id FROM archive_videos WHERE {clause} ORDER BY {order}",
                    params,
                )
            ]
        items = []
        for row in rows:
            item = dict(row)
            item["duration_text"] = duration_text(row["duration"])
            items.append(item)
        return {
            "items": items,
            "matching_ids": matching_ids,
            "matched": matched,
            "offset": offset,
            "limit": limit,
            "sort": sort,
            "query": query,
            "channel": channel,
            "stats": db.archive_stats(),
            "channels": db.archive_channels(),
            "index_status": self.indexer.status(),
        }

    def remove_from_archive(self, video_ids: list[str]) -> dict:
        ids = {str(value) for value in video_ids if value}
        if not ids:
            return {"ok": True, "removed": 0}
        settings = db.get_all_settings()
        path = Path(str(settings.get("archive_path") or ""))
        removed = 0
        with _ARCHIVE_FILE_LOCK:
            try:
                if path.exists():
                    shutil.copy2(path, path.with_suffix(path.suffix + ".bak"))
                    lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
                else:
                    lines = []
                new_lines = []
                for line in lines:
                    parts = line.split()
                    if parts and parts[-1] in ids:
                        removed += 1
                        continue
                    new_lines.append(line)
                if removed:
                    temp = path.with_name(path.name + ".tmp")
                    temp.write_text("\n".join(new_lines) + "\n", encoding="utf-8")
                    os.replace(temp, path)
            except OSError as exc:
                raise RuntimeError(f"Could not update archive file: {exc}") from exc
        db.mark_archive_removed(list(ids))
        try:
            stat = path.stat()
            db.set_meta(
                {
                    "archive_signature": f"{stat.st_mtime_ns}:{stat.st_size}",
                    "archive_last_sync": db.iso(),
                }
            )
        except OSError:
            pass
        return {"ok": True, "removed": removed}

    def redownload(self, video_ids: list[str], manager) -> dict:
        queued = 0
        skipped = 0
        missing = 0
        for video_id in dict.fromkeys(str(x) for x in video_ids if x):
            if queued + skipped >= 5000:
                break
            row = db.archive_video(video_id)
            if not row:
                missing += 1
                continue
            if db.job_exists_for_video(video_id):
                skipped += 1
                continue
            manager.enqueue(
                url=youtube.video_url(video_id),
                video_id=video_id,
                title=row.get("title"),
                channel_name=row.get("channel_name"),
                thumbnail=row.get("thumbnail"),
                job_type="manual-force",
            )
            queued += 1
        return {
            "ok": True,
            "queued": queued,
            "skipped": skipped,
            "missing": missing,
        }

    def start_index(self, retry_failed: bool = False) -> dict:
        self.sync(force=False)
        if retry_failed:
            db.reset_failed_archive_metadata()
        return self.indexer.start()

    def stop(self) -> None:
        self.indexer.stop()


class ArchiveIndexer:
    """Fetch metadata once per archived video and cache it in SQLite."""

    def __init__(self):
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._pause = threading.Event()
        self._lock = threading.Lock()
        self._context: tuple[float | None, str | None, str | None] = (None, None, None)
        self._state = {
            "running": False,
            "paused": False,
            "total": 0,
            "processed": 0,
            "failed": 0,
            "current": None,
            "started_at": "",
            "finished_at": "",
            "message": "Idle",
        }

    def status(self) -> dict:
        with self._lock:
            state = dict(self._state)
        stats = db.archive_stats()
        state["pending"] = stats["pending"]
        state["indexed"] = stats["indexed"]
        state["failed_total"] = stats["failed"]
        return state

    def start(self) -> dict:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return dict(self._state)
            pending = db.archive_stats()["pending"]
            if pending == 0:
                self._state.update(
                    {
                        "running": False,
                        "paused": False,
                        "message": "No pending metadata",
                        "total": 0,
                        "processed": 0,
                        "failed": 0,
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
                    "total": pending,
                    "processed": 0,
                    "failed": 0,
                    "current": None,
                    "started_at": db.iso(),
                    "finished_at": "",
                    "message": "Indexing metadata…",
                }
            )
            self._thread = threading.Thread(
                target=self._run, name="archive-indexer", daemon=True
            )
            self._thread.start()
            return dict(self._state)

    def pause(self) -> dict:
        self._pause.set()
        with self._lock:
            self._state["paused"] = True
            self._state["message"] = "Paused"
        return self.status()

    def resume(self) -> dict:
        self._pause.clear()
        with self._lock:
            self._state["paused"] = False
            self._state["message"] = "Indexing metadata…"
        return self.status()

    def stop(self) -> None:
        self._stop.set()
        self._pause.clear()
        if self._thread:
            self._thread.join(timeout=5)

    def _set(self, **values) -> None:
        with self._lock:
            self._state.update(values)

    def _run(self) -> None:
        settings = db.get_all_settings()
        cookies = youtube.load_cookie_dict(
            str(settings.get("cookies_path") or "")
        )
        context = self._get_context(cookies)
        executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="archive-meta")
        try:
            while not self._stop.is_set():
                while self._pause.is_set() and not self._stop.is_set():
                    time.sleep(0.5)
                if self._stop.is_set():
                    break
                pending = db.query(
                    "SELECT video_id FROM archive_videos "
                    "WHERE in_archive = 1 AND metadata_status = 'pending' "
                    "ORDER BY first_seen_at LIMIT 40"
                )
                if not pending:
                    break
                ids = [row["video_id"] for row in pending]
                futures = {
                    executor.submit(
                        self._fetch_one, video_id, context, cookies
                    ): video_id
                    for video_id in ids
                }
                results = []
                for future in as_completed(futures):
                    video_id = futures[future]
                    try:
                        results.append(future.result())
                    except Exception as exc:  # noqa: BLE001
                        log.warning("Archive metadata failed for %s: %s", video_id, exc)
                        results.append(
                            (
                                video_id,
                                None,
                                None,
                                None,
                                None,
                                None,
                                None,
                                None,
                                None,
                                "failed",
                                str(exc)[:500],
                                db.iso(),
                            )
                        )
                db.update_archive_metadata_bulk(results)
                ok = sum(1 for row in results if row[9] == "ok")
                failed = len(results) - ok
                with self._lock:
                    self._state["processed"] += len(results)
                    self._state["failed"] += failed
                    self._state["total"] = max(
                        self._state["total"], self._state["processed"]
                    )
                    self._state["current"] = results[-1][0] if results else None
                time.sleep(0.15)
            self._set(
                running=False,
                paused=False,
                current=None,
                finished_at=db.iso(),
                message="Index complete",
            )
        except Exception as exc:  # noqa: BLE001
            log.exception("Archive indexer failed")
            self._set(
                running=False,
                paused=False,
                current=None,
                finished_at=db.iso(),
                message=f"Index failed: {exc}",
            )
        finally:
            executor.shutdown(wait=False, cancel_futures=True)

    def _get_context(self, cookies: dict) -> tuple:
        now = time.time()
        cached_at, key, version = self._context
        if key and version and cached_at and now - cached_at < 3600:
            return self._context
        try:
            with httpx.Client(
                timeout=25, follow_redirects=True, headers={"User-Agent": USER_AGENT}
            ) as client:
                response = client.get(
                    "https://www.youtube.com/watch?v=dQw4w9WgXcQ", cookies=cookies
                )
                response.raise_for_status()
                text = response.text
            key_match = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', text)
            version_match = re.search(r'"INNERTUBE_CLIENT_VERSION":"([^"]+)"', text)
            if key_match:
                self._context = (
                    now,
                    key_match.group(1),
                    version_match.group(1) if version_match else "2.20260101.00.00",
                )
                return self._context
        except httpx.HTTPError as exc:
            log.warning("Could not get YouTube API context: %s", exc)
        return (None, None, None)

    def _fetch_one(self, video_id: str, context: tuple, cookies: dict) -> tuple:
        title = channel = channel_id = upload_date = thumbnail = None
        duration = view_count = None
        error = None
        try:
            with httpx.Client(
                timeout=25,
                follow_redirects=True,
                headers={"User-Agent": USER_AGENT},
            ) as client:
                _, key, version = context
                if key:
                    payload = {
                        "context": {
                            "client": {
                                "clientName": "WEB",
                                "clientVersion": version,
                                "hl": "en",
                                "gl": "US",
                            }
                        },
                        "videoId": video_id,
                    }
                    headers = {
                        "Accept-Language": "en-US,en;q=0.9",
                        "Content-Type": "application/json",
                        "X-YouTube-Client-Name": "1",
                        "X-YouTube-Client-Version": version,
                        "Origin": "https://www.youtube.com",
                        "Referer": "https://www.youtube.com/",
                    }
                    response = client.post(
                        f"https://www.youtube.com/youtubei/v1/player?key={key}",
                        json=payload,
                        headers=headers,
                        cookies=cookies,
                    )
                    if response.status_code == 200:
                        data = response.json()
                        details = data.get("videoDetails") or {}
                        micro = (
                            (data.get("microformat") or {}).get(
                                "playerMicroformatRenderer"
                            )
                            or {}
                        )
                        title = _clean(details.get("title"))
                        channel = _clean(details.get("author"))
                        channel_id = _clean(details.get("channelId"))
                        duration = int(details.get("lengthSeconds") or 0) or None
                        if details.get("viewCount") is not None:
                            try:
                                view_count = int(details.get("viewCount"))
                            except (TypeError, ValueError):
                                view_count = None
                        thumbs = (details.get("thumbnail") or {}).get("thumbnails") or []
                        if thumbs:
                            thumbnail = thumbs[-1].get("url")
                        upload_date = _upload_date(
                            micro.get("publishDate") or micro.get("uploadDate")
                        )
                if not title:
                    # Lightweight fallback for pages that need a watch-page context.
                    response = client.get(
                        f"https://www.youtube.com/watch?v={video_id}",
                        cookies=cookies,
                    )
                    if response.status_code == 200:
                        index = response.text.find("ytInitialPlayerResponse")
                        start = response.text.find("{", index)
                        if index >= 0 and start >= 0:
                            data, _ = json.JSONDecoder().raw_decode(response.text[start:])
                            details = data.get("videoDetails") or {}
                            micro = (
                                (data.get("microformat") or {}).get(
                                    "playerMicroformatRenderer"
                                )
                                or {}
                            )
                            title = _clean(details.get("title"))
                            channel = _clean(details.get("author"))
                            channel_id = _clean(details.get("channelId"))
                            duration = int(details.get("lengthSeconds") or 0) or None
                            if details.get("viewCount") is not None:
                                try:
                                    view_count = int(details.get("viewCount"))
                                except (TypeError, ValueError):
                                    view_count = None
                            thumbs = (details.get("thumbnail") or {}).get("thumbnails") or []
                            if thumbs:
                                thumbnail = thumbs[-1].get("url")
                            upload_date = _upload_date(
                                micro.get("publishDate") or micro.get("uploadDate")
                            )
                if not title:
                    # Last-resort title/channel via oEmbed.
                    response = client.get(
                        "https://www.youtube.com/oembed",
                        params={
                            "url": f"https://www.youtube.com/watch?v={video_id}",
                            "format": "json",
                        },
                    )
                    if response.status_code == 200:
                        data = response.json()
                        title = _clean(data.get("title"))
                        channel = _clean(data.get("author_name"))
        except Exception as exc:  # noqa: BLE001
            error = f"{type(exc).__name__}: {exc}"
        time.sleep(0.15 + random.random() * 0.25)
        if title:
            return (
                video_id,
                title,
                channel_id,
                channel,
                upload_date,
                duration,
                view_count,
                thumbnail,
                None,
                "ok",
                None,
                db.iso(),
            )
        return (
            video_id,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            "failed",
            (error or "Metadata unavailable")[:500],
            db.iso(),
        )
