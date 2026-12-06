"""Cached media server reachability checks.

The dashboard should not depend on whether the settings page happened to be
visited.  We keep the last successful/failed probe for each configured server
and refresh it at most once every 24 hours.
"""

from __future__ import annotations

import threading
from datetime import datetime, timedelta, timezone
from typing import Any

from . import db, media_servers

CHECK_INTERVAL = timedelta(hours=24)
_lock = threading.RLock()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _server_config(settings: dict[str, Any]) -> dict[str, dict[str, Any]]:
    plex_url = str(settings.get("plex_url") or "").strip()
    plex_token = str(settings.get("plex_token") or "").strip()
    jellyfin_url = str(settings.get("jellyfin_url") or "").strip()
    jellyfin_key = str(settings.get("jellyfin_api_key") or "").strip()
    return {
        "plex": {
            "configured": bool(plex_url and plex_token),
            "url": plex_url,
        },
        "jellyfin": {
            "configured": bool(jellyfin_url and jellyfin_key),
            "url": jellyfin_url,
            "enabled": bool(settings.get("jellyfin_enabled")),
        },
    }


def _empty_entry(configured: bool, url: str) -> dict[str, Any]:
    return {
        "configured": configured,
        "url": url,
        "ok": False,
        "error": None,
        "server": None,
        "version": None,
        "checked_at": None,
    }


def _is_stale(checked_at: str | None) -> bool:
    stamp = db.parse_dt(checked_at)
    if not stamp:
        return True
    return (_now() - stamp) > CHECK_INTERVAL


def _rebuild_summary(snapshot: dict[str, Any]) -> dict[str, Any]:
    connected = [
        name
        for name in ("plex", "jellyfin")
        if snapshot.get(name, {}).get("configured")
        and snapshot.get(name, {}).get("ok")
    ]
    snapshot["configured"] = any(
        snapshot.get(name, {}).get("configured") for name in ("plex", "jellyfin")
    )
    snapshot["connected"] = connected
    return snapshot


def cached_snapshot(settings: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return configured servers plus the last cached probe results."""
    settings = settings or db.get_all_settings()
    config = _server_config(settings)
    cached = settings.get("media_health")
    if not isinstance(cached, dict):
        cached = {}
    checked_at = str(settings.get("media_health_checked_at") or "")

    snapshot: dict[str, Any] = {"checked_at": checked_at}
    for name in ("plex", "jellyfin"):
        entry = cached.get(name)
        if not isinstance(entry, dict):
            entry = {}
        base = _empty_entry(config[name]["configured"], config[name]["url"])
        base.update(entry)
        base["configured"] = config[name]["configured"]
        base["url"] = config[name]["url"]
        if not config[name]["configured"]:
            base.update(
                {
                    "ok": False,
                    "error": None,
                    "server": None,
                    "version": None,
                    "checked_at": None,
                }
            )
        snapshot[name] = base
    snapshot["stale"] = _is_stale(checked_at)
    return _rebuild_summary(snapshot)


def refresh(force: bool = False) -> dict[str, Any]:
    """Probe configured servers and persist the result for the dashboard."""
    with _lock:
        settings = db.get_all_settings()
        snapshot = cached_snapshot(settings)
        if force or snapshot.get("stale") or not snapshot.get("checked_at"):
            config = _server_config(settings)
            verify = bool(settings.get("media_tls_verify", False))
            now = db.iso()
            result: dict[str, Any] = {"checked_at": now}
            for name in ("plex", "jellyfin"):
                entry = _empty_entry(config[name]["configured"], config[name]["url"])
                entry["checked_at"] = now
                if config[name]["configured"]:
                    try:
                        if name == "plex":
                            info = media_servers.plex_test(
                                config[name]["url"],
                                str(settings.get("plex_token") or ""),
                                verify=verify,
                            )
                        else:
                            info = media_servers.jellyfin_test(
                                config[name]["url"],
                                str(settings.get("jellyfin_api_key") or ""),
                                verify=verify,
                            )
                        entry.update(
                            {
                                "ok": True,
                                "server": info.get("server"),
                                "version": info.get("version"),
                                "error": None,
                            }
                        )
                    except Exception as exc:  # noqa: BLE001
                        entry.update({"ok": False, "error": str(exc)})
                result[name] = entry
            _rebuild_summary(result)
            db.set_settings(
                {
                    "media_health": result,
                    "media_health_checked_at": now,
                }
            )
            return result
        return snapshot


def record_test(
    server: str,
    info: dict[str, Any] | None = None,
    error: str | None = None,
) -> dict[str, Any]:
    """Update the cache immediately after a manual Test & load action."""
    if server not in ("plex", "jellyfin"):
        return cached_snapshot()
    with _lock:
        settings = db.get_all_settings()
        config = _server_config(settings)
        snapshot = cached_snapshot(settings)
        now = db.iso()
        entry = snapshot.get(server) or _empty_entry(True, "")
        entry["configured"] = config[server]["configured"]
        entry["url"] = config[server]["url"]
        entry["checked_at"] = now
        entry["ok"] = (
            config[server]["configured"] and error is None and info is not None
        )
        entry["error"] = error
        entry["server"] = (info or {}).get("server")
        entry["version"] = (info or {}).get("version")
        snapshot[server] = entry
        snapshot["checked_at"] = now
        snapshot["stale"] = False
        _rebuild_summary(snapshot)
        db.set_settings(
            {
                "media_health": snapshot,
                "media_health_checked_at": now,
            }
        )
        return snapshot


def record_overview(
    plex_info: dict[str, Any],
    jellyfin_info: dict[str, Any],
) -> dict[str, Any]:
    """Update the cache from the live overview probes."""
    with _lock:
        settings = db.get_all_settings()
        config = _server_config(settings)
        now = db.iso()
        snapshot: dict[str, Any] = {"checked_at": now}
        for name, info in (("plex", plex_info), ("jellyfin", jellyfin_info)):
            configured = bool(config[name]["configured"])
            entry = _empty_entry(configured, config[name]["url"])
            if configured:
                entry.update(
                    {
                        "ok": bool(info.get("ok")),
                        "server": info.get("server"),
                        "version": info.get("version"),
                        "error": info.get("error"),
                        "checked_at": now,
                    }
                )
            snapshot[name] = entry
        _rebuild_summary(snapshot)
        db.set_settings(
            {
                "media_health": snapshot,
                "media_health_checked_at": now,
            }
        )
        return snapshot


def invalidate() -> None:
    with _lock:
        db.set_settings({"media_health": {}, "media_health_checked_at": ""})
