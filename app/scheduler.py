"""Scheduling: channel polls, daily yt-dlp updates and media rescans."""

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from tzlocal import get_localzone

from . import db, media_health, media_servers, updater, video_metadata, youtube
from .downloader import DownloadManager, archive_ids, is_video_known

log = logging.getLogger(__name__)


def compute_next_check(channel: dict, settings: dict) -> str | None:
    mode = channel.get("schedule_mode") or "interval"
    if mode == "manual":
        return None
    now = datetime.now(timezone.utc)
    if mode == "cron" and channel.get("cron"):
        try:
            trigger = CronTrigger.from_crontab(
                str(channel["cron"]), timezone=get_localzone()
            )
            next_fire = trigger.get_next_fire_time(None, datetime.now(get_localzone()))
            if next_fire:
                return db.iso(next_fire.astimezone(timezone.utc))
        except (ValueError, TypeError) as exc:
            log.warning("Invalid cron for channel %s: %s", channel.get("id"), exc)
    minutes = int(channel.get("interval_minutes") or settings.get("default_interval_minutes") or 360)
    minutes = max(5, minutes)
    return db.iso(now + timedelta(minutes=minutes))


def validate_cron(expression: str) -> str:
    expression = (expression or "").strip()
    if not expression:
        raise ValueError("Cron expression is empty")
    try:
        CronTrigger.from_crontab(expression, timezone=get_localzone())
    except (ValueError, TypeError) as exc:
        raise ValueError(f"Invalid cron expression: {exc}") from exc
    return expression


class Services:
    def __init__(self, manager: DownloadManager):
        self.manager = manager
        self.scheduler = BackgroundScheduler()
        self.executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="yt-ops")
        self.backlog_executor = ThreadPoolExecutor(
            max_workers=2, thread_name_prefix="channel-backlog"
        )
        self._channel_locks: dict[int, threading.Lock] = {}
        self._locks_lock = threading.Lock()
        self._scan_timer: threading.Timer | None = None
        self._scan_lock = threading.Lock()
        self._started = False

    # -- lifecycle ---------------------------------------------------------

    def start(self) -> None:
        if self._started:
            return
        self.scheduler.start()
        self.scheduler.add_job(
            self.tick_channels,
            "interval",
            seconds=20,
            id="channel_tick",
            max_instances=1,
            coalesce=True,
            replace_existing=True,
        )
        self.scheduler.add_job(
            self.startup_tasks,
            "date",
            run_date=datetime.now(get_localzone()) + timedelta(seconds=5),
            id="startup_tasks",
            replace_existing=True,
        )
        self.scheduler.add_job(
            self.refresh_media_health,
            "interval",
            hours=1,
            id="media_health_check",
            max_instances=1,
            coalesce=True,
            replace_existing=True,
        )
        self.reschedule_auto_update()
        self._started = True

    def shutdown(self) -> None:
        try:
            self.scheduler.shutdown(wait=False)
        except Exception:  # noqa: BLE001
            pass
        with self._scan_lock:
            if self._scan_timer:
                self._scan_timer.cancel()
        self.executor.shutdown(wait=False, cancel_futures=True)
        self.backlog_executor.shutdown(wait=False, cancel_futures=True)

    def startup_tasks(self) -> None:
        self.resolve_pending_channels()
        settings = db.get_all_settings()
        self.check_for_updates(
            update_if_available=bool(settings.get("auto_update_enabled", True))
        )
        self.refresh_media_health_async()

    # -- channels ----------------------------------------------------------

    def _channel_lock(self, channel_pk: int) -> threading.Lock:
        with self._locks_lock:
            return self._channel_locks.setdefault(channel_pk, threading.Lock())

    def sync_channel_async(self, channel_pk: int, manual: bool = False) -> None:
        self.executor.submit(self.sync_channel, channel_pk, manual)

    def sync_channel(self, channel_pk: int, manual: bool = False) -> dict:
        lock = self._channel_lock(channel_pk)
        if not lock.acquire(blocking=False):
            return {"ok": False, "message": "A check is already running for this channel"}
        try:
            channel = db.get_channel(channel_pk)
            if not channel:
                return {"ok": False, "message": "Channel not found"}
            if db.active_backlog(channel_pk):
                return {
                    "ok": False,
                    "message": "The initial channel backlog is still running",
                }
            settings = db.get_all_settings()
            cookies = str(settings.get("cookies_path") or "") or None
            if channel.get("resolve_pending"):
                # Give imported/unresolved channels another chance when the user
                # explicitly checks them.
                self._resolve_channel(channel_pk)
                channel = db.get_channel(channel_pk) or channel
                if channel.get("resolve_pending"):
                    return {
                        "ok": False,
                        "message": channel.get("last_error")
                        or "Channel could not be resolved",
                    }
            try:
                videos = youtube.list_channel_videos(
                    channel["url"],
                    limit=int(channel.get("max_videos") or 10),
                    cookies_path=cookies,
                )
                queued = 0
                skipped = 0
                for video in videos:
                    vid = video.get("video_id")
                    if not vid:
                        continue
                    if is_video_known(vid, settings) or db.job_exists_for_video(vid):
                        skipped += 1
                        continue
                    self.manager.enqueue(
                        url=video["url"],
                        video_id=vid,
                        title=video.get("title"),
                        channel_name=video.get("channel_name") or channel.get("name"),
                        thumbnail=video.get("thumbnail"),
                        job_type="channel",
                        channel_pk=channel_pk,
                    )
                    queued += 1
                summary = (
                    f"Checked {len(videos)} recent video(s); queued {queued}; "
                    f"skipped {skipped} already known"
                )
                next_check = (
                    compute_next_check(channel, settings)
                    if channel.get("auto_download") and channel.get("enabled")
                    else None
                )
                db.update_channel(
                    channel_pk,
                    {
                        "last_checked": db.iso(),
                        "last_error": None,
                        "last_summary": summary,
                        "next_check_at": next_check,
                    },
                )
                log.info("Channel %s sync: %s", channel.get("name"), summary)
                return {"ok": True, "message": summary, "queued": queued, "skipped": skipped}
            except Exception as exc:  # noqa: BLE001
                log.warning("Channel %s check failed: %s", channel.get("name"), exc)
                next_check = (
                    compute_next_check(channel, settings)
                    if channel.get("auto_download") and channel.get("enabled")
                    else None
                )
                db.update_channel(
                    channel_pk,
                    {
                        "last_checked": db.iso(),
                        "last_error": str(exc)[:2000],
                        "next_check_at": next_check,
                    },
                )
                return {"ok": False, "message": str(exc)}
        finally:
            lock.release()

    def tick_channels(self) -> None:
        settings = db.get_all_settings()
        if not settings.get("auto_sync_enabled", True):
            return
        for channel in db.channels_due():
            if db.active_backlog(channel["id"]):
                continue
            # Move the next check forward immediately so a slow sync can't be
            # started twice by overlapping ticks.
            db.update_channel(
                channel["id"],
                {"next_check_at": compute_next_check(channel, settings)},
            )
            self.sync_channel_async(channel["id"], manual=False)

    def check_all_channels(self) -> int:
        channels = [c for c in db.list_channels() if c.get("enabled")]
        for channel in channels:
            self.sync_channel_async(channel["id"], manual=True)
        return len(channels)

    # -- initial backlog ---------------------------------------------------

    def start_backlog(
        self,
        channel_pk: int,
        mode: str,
        count: int | None = None,
        after_date: str | None = None,
    ) -> dict | None:
        if mode not in ("last_n", "from_date", "full"):
            raise ValueError("Invalid backlog mode")
        backlog_id = db.create_backlog(
            channel_pk,
            mode,
            count if mode == "last_n" else None,
            after_date if mode == "from_date" else None,
        )
        try:
            self.backlog_executor.submit(self._run_backlog, backlog_id)
        except RuntimeError as exc:
            db.update_backlog(
                backlog_id,
                {
                    "status": "failed",
                    "error": f"Could not start backlog: {exc}",
                    "finished_at": db.iso(),
                },
            )
        return db.get_backlog(backlog_id)

    def _run_backlog(self, backlog_id: int) -> None:
        backlog = db.get_backlog(backlog_id)
        if not backlog:
            return
        channel_pk = backlog["channel_pk"]
        channel = db.get_channel(channel_pk)
        if not channel:
            db.update_backlog(
                backlog_id,
                {
                    "status": "failed",
                    "error": "Channel was removed",
                    "finished_at": db.iso(),
                },
            )
            return
        settings = db.get_all_settings()
        cookies_path = str(settings.get("cookies_path") or "") or None
        cookies = youtube.load_cookie_dict(cookies_path)
        archive_known: set[str] = set()
        if settings.get("use_archive", True):
            try:
                archive_known = set(
                    archive_ids(str(settings.get("archive_path") or ""))
                )
            except OSError:
                archive_known = set()
        counters = {"scanned": 0, "queued": 0, "skipped": 0, "failed": 0}

        def known(video_id: str) -> bool:
            return db.video_known(video_id) or video_id in archive_known
        db.update_backlog(
            backlog_id,
            {"status": "listing", "started_at": db.iso(), "error": None},
        )

        def flush() -> None:
            db.update_backlog(backlog_id, dict(counters))

        def enqueue(entry: dict, item: dict | None = None) -> None:
            item = item or youtube.channel_video_item(entry)
            if not item:
                counters["failed"] += 1
                return
            video_id = item.get("video_id")
            if not video_id:
                counters["failed"] += 1
                return
            if known(video_id) or db.job_exists_for_video(video_id):
                counters["skipped"] += 1
                return
            self.manager.enqueue(
                url=item["url"],
                video_id=video_id,
                title=item.get("title"),
                channel_name=item.get("channel_name") or channel.get("name"),
                thumbnail=item.get("thumbnail"),
                job_type="channel",
                channel_pk=channel_pk,
            )
            counters["queued"] += 1

        try:
            mode = backlog["mode"]
            limit = int(backlog.get("count") or 10) if mode == "last_n" else None
            data = youtube.list_channel_entries(
                channel["url"], limit=limit, cookies_path=cookies_path
            )
            entries = [
                entry for entry in (data.get("entries") or []) if isinstance(entry, dict)
            ]
            total = len(entries)
            db.update_backlog(
                backlog_id,
                {"status": "running", "total": total},
            )

            if mode in ("last_n", "full"):
                for index, entry in enumerate(entries, start=1):
                    counters["scanned"] += 1
                    enqueue(entry)
                    if index % 10 == 0:
                        flush()
            else:
                after_date = backlog.get("after_date")
                try:
                    cutoff = datetime.strptime(str(after_date), "%Y-%m-%d").strftime(
                        "%Y%m%d"
                    )
                except (TypeError, ValueError) as exc:
                    raise ValueError(
                        "A valid backlog start date is required (YYYY-MM-DD)"
                    ) from exc

                context = video_metadata.get_context(cookies)
                with ThreadPoolExecutor(
                    max_workers=4, thread_name_prefix="backlog-meta"
                ) as pool:
                    for start in range(0, len(entries), 20):
                        chunk = entries[start : start + 20]
                        dates: dict[str, str] = {}
                        missing: list[dict] = []
                        for entry in chunk:
                            video_id = str(entry.get("id") or "")
                            cached = db.archive_video(video_id) if video_id else None
                            if cached and cached.get("upload_date"):
                                dates[video_id] = cached["upload_date"]
                            elif video_id:
                                missing.append(entry)
                        futures = {
                            pool.submit(
                                video_metadata.fetch_metadata,
                                str(entry.get("id")),
                                cookies,
                                context,
                            ): str(entry.get("id"))
                            for entry in missing
                        }
                        for future, video_id in futures.items():
                            try:
                                meta = future.result()
                                if meta.get("upload_date"):
                                    dates[video_id] = meta["upload_date"]
                            except Exception:  # noqa: BLE001
                                pass

                        dated = []
                        for entry in chunk:
                            counters["scanned"] += 1
                            video_id = str(entry.get("id") or "")
                            date = dates.get(video_id)
                            if date:
                                dated.append(date)
                            if date and date >= cutoff:
                                enqueue(entry)
                            elif not date:
                                counters["failed"] += 1
                        flush()
                        # Channel tabs are newest-first. Once a whole batch is
                        # dated and older than the cutoff we can stop.
                        if len(dated) == len(chunk) and all(d < cutoff for d in dated):
                            break
                        time.sleep(0.2)
            flush()
            summary = (
                f"Initial backlog: queued {counters['queued']}, "
                f"skipped {counters['skipped']} already known"
            )
            db.update_backlog(
                backlog_id,
                {
                    "status": "completed",
                    "finished_at": db.iso(),
                    "error": None,
                },
            )
            next_check = (
                compute_next_check(channel, settings)
                if channel.get("auto_download") and channel.get("enabled")
                else None
            )
            db.update_channel(
                channel_pk,
                {"last_summary": summary, "next_check_at": next_check},
            )
            log.info("Channel %s %s", channel.get("name"), summary)
        except Exception as exc:  # noqa: BLE001
            log.warning("Backlog for channel %s failed: %s", channel.get("name"), exc)
            flush()
            db.update_backlog(
                backlog_id,
                {
                    "status": "failed",
                    "error": str(exc)[:2000],
                    "finished_at": db.iso(),
                },
            )
            db.update_channel(channel_pk, {"last_error": str(exc)[:2000]})

    # -- imports -----------------------------------------------------------

    def resolve_pending_channels(self) -> None:
        for channel in db.list_channels():
            if channel.get("resolve_pending"):
                self.executor.submit(self._resolve_channel, channel["id"])

    def _resolve_channel(self, channel_pk: int) -> None:
        channel = db.get_channel(channel_pk)
        if not channel:
            return
        settings = db.get_all_settings()
        try:
            info = youtube.resolve_channel(
                channel["url"], cookies_path=str(settings.get("cookies_path") or "") or None
            )
            db.update_channel(
                channel_pk,
                {
                    "url": info.get("url") or channel["url"],
                    "name": info.get("name") or channel["name"],
                    "channel_id": info.get("channel_id"),
                    "handle": info.get("handle"),
                    "thumbnail": info.get("thumbnail"),
                    "description": info.get("description"),
                    "resolve_pending": 0,
                    "last_error": None,
                },
            )
        except Exception as exc:  # noqa: BLE001
            db.update_channel(
                channel_pk, {"resolve_pending": 1, "last_error": str(exc)[:1000]}
            )

    # -- updates -----------------------------------------------------------

    def reschedule_auto_update(self) -> None:
        settings = db.get_all_settings()
        try:
            self.scheduler.remove_job("auto_update")
        except Exception:  # noqa: BLE001
            pass
        if not settings.get("auto_update_enabled", True):
            return
        time_value = str(settings.get("auto_update_time") or "04:00")
        try:
            hour, minute = [int(part) for part in time_value.split(":")[:2]]
        except (ValueError, TypeError):
            hour, minute = 4, 0
        self.scheduler.add_job(
            self.check_for_updates,
            "cron",
            hour=hour,
            minute=minute,
            id="auto_update",
            kwargs={"update_if_available": True},
            replace_existing=True,
            max_instances=1,
        )

    def check_for_updates(self, update_if_available: bool = False) -> dict:
        try:
            result = updater.check(force=True)
        except Exception as exc:  # noqa: BLE001
            log.warning("Update check failed: %s", exc)
            return {"ok": False, "error": str(exc)}
        db.set_settings(
            {
                "last_update_check": db.iso(),
                "latest_version": result.get("latest") or "",
            }
        )
        if update_if_available and result.get("update_available"):
            log.info("Updating yt-dlp %s -> %s", result.get("current"), result.get("latest"))
            try:
                update_result = updater.run_update()
                result["update_result"] = update_result
                result["current"] = update_result.get("after") or result.get("current")
                result["update_available"] = False
                db.set_settings(
                    {
                        "latest_version": result.get("latest") or "",
                        "last_update_result": update_result,
                    }
                )
            except Exception as exc:  # noqa: BLE001
                log.warning("yt-dlp update failed: %s", exc)
                result["update_error"] = str(exc)
        return result

    def run_update_now(self) -> dict:
        result = updater.run_update()
        db.set_settings(
            {
                "last_update_check": db.iso(),
                "latest_version": updater.latest_version(force=True),
                "last_update_result": result,
            }
        )
        return result

    # -- media server scans ------------------------------------------------

    def refresh_media_health(self, force: bool = False) -> dict | None:
        try:
            return media_health.refresh(force=force)
        except Exception:  # noqa: BLE001
            log.exception("Media server health check failed")
            return None

    def refresh_media_health_async(self, force: bool = False) -> None:
        self.executor.submit(self.refresh_media_health, force)

    def on_download_complete(self, job: dict | None) -> None:
        if not job or job.get("status") != "completed":
            return
        settings = db.get_all_settings()
        if not settings.get("media_scan_after_download", True):
            return
        if not (
            (settings.get("plex_url") and settings.get("plex_token"))
            or (settings.get("jellyfin_enabled") and settings.get("jellyfin_url") and settings.get("jellyfin_api_key"))
        ):
            return
        delay = max(5, int(settings.get("media_scan_delay_seconds") or 20))
        with self._scan_lock:
            if self._scan_timer:
                self._scan_timer.cancel()
            timer = threading.Timer(delay, self.scan_media)
            timer.daemon = True
            self._scan_timer = timer
            timer.start()

    def scan_media(self, server: str = "both") -> dict:
        settings = db.get_all_settings()
        verify = bool(settings.get("media_tls_verify", False))
        results: dict[str, dict] = {}
        if server in ("both", "plex") and settings.get("plex_url") and settings.get("plex_token"):
            try:
                results["plex"] = media_servers.plex_scan(
                    settings["plex_url"],
                    settings["plex_token"],
                    [str(k) for k in (settings.get("plex_sections") or [])],
                    verify=verify,
                )
            except Exception as exc:  # noqa: BLE001
                results["plex"] = {"ok": False, "error": str(exc)}
        if (
            server in ("both", "jellyfin")
            and settings.get("jellyfin_enabled")
            and settings.get("jellyfin_url")
            and settings.get("jellyfin_api_key")
        ):
            try:
                results["jellyfin"] = media_servers.jellyfin_scan(
                    settings["jellyfin_url"],
                    settings["jellyfin_api_key"],
                    [str(key) for key in (settings.get("jellyfin_sections") or [])],
                    verify=verify,
                )
            except Exception as exc:  # noqa: BLE001
                results["jellyfin"] = {"ok": False, "error": str(exc)}
        db.set_settings(
            {
                "last_media_scan": db.iso(),
                "last_media_scan_result": results,
            }
        )
        return results
