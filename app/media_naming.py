"""YouTube title cleanup for Plex and Jellyfin libraries."""

from __future__ import annotations

import hashlib
import logging
import re
import threading
import time
from datetime import datetime
from pathlib import Path

from . import db, media_servers

log = logging.getLogger(__name__)

_TITLE_RE = re.compile(r" - S\d{4}E\d{4} - (.*)$", re.I)
_TITLE_RE_LOOSE = re.compile(r"S\d{4}E\d{4} - (.*)$", re.I)
_GENERIC_RE = re.compile(r"^Episode\s+\d+$", re.I)
_EPISODE_MARKER_RE = re.compile(r"S\d{4}E\d{4}", re.I)
_BAD_EXTENSIONS = (".part", ".ytdl", ".temp.mp4", ".temp.mkv", ".tmp")

# yt-dlp sanitizes some characters for filesystem compatibility. Turn the
# common fullwidth replacements back into their human-readable forms.
_FULLWIDTH = str.maketrans(
    {
        "：": ":",
        "？": "?",
        "！": "!",
        "＂": '"',
        "＃": "#",
        "＄": "$",
        "％": "%",
        "＆": "&",
        "＇": "'",
        "（": "(",
        "）": ")",
        "＊": "*",
        "＋": "+",
        "，": ",",
        "－": "-",
        "．": ".",
        "／": "/",
        "；": ";",
        "＜": "<",
        "＝": "=",
        "＞": ">",
        "＠": "@",
        "［": "[",
        "＼": "\\",
        "］": "]",
        "＾": "^",
        "＿": "_",
        "｀": "`",
        "｛": "{",
        "｜": "|",
        "｝": "}",
        "～": "~",
        "⧸": "/",
    }
)

_CACHE: dict[tuple, tuple[float, dict]] = {}
_CACHE_LOCK = threading.Lock()
_CACHE_TTL = 300


class NamingError(RuntimeError):
    pass


def invalidate_cache() -> None:
    with _CACHE_LOCK:
        _CACHE.clear()


def _hash(value: str) -> str:
    return hashlib.sha256((value or "").encode("utf-8")).hexdigest()[:16]


def _cache_key(server: str, settings: dict) -> tuple:
    if server == "plex":
        return (
            "plex",
            settings.get("plex_url"),
            _hash(str(settings.get("plex_token") or "")),
            tuple(str(x) for x in (settings.get("plex_sections") or [])),
        )
    return (
        "jellyfin",
        settings.get("jellyfin_url"),
        _hash(str(settings.get("jellyfin_api_key") or "")),
        tuple(str(x) for x in (settings.get("jellyfin_sections") or [])),
    )


def _clean_title(value: str | None) -> str:
    title = (value or "").translate(_FULLWIDTH).strip()
    title = re.sub(r"\s+", " ", title)
    return title


def _filter_name(name: str) -> bool:
    lower = name.lower()
    return not any(lower.endswith(ext) or ext in lower for ext in _BAD_EXTENSIONS)


def _parse_from_filename(stem: str) -> str | None:
    match = _TITLE_RE.search(stem) or _TITLE_RE_LOOSE.search(stem)
    if match:
        return _clean_title(match.group(1)) or None
    return None


def _db_title_map() -> dict[str, str]:
    mapping: dict[str, str] = {}
    try:
        rows = db.query(
            "SELECT title, filepath FROM videos WHERE title IS NOT NULL AND filepath IS NOT NULL"
        )
    except Exception:
        return mapping
    for row in rows:
        path = str(row["filepath"] or "").replace("\\", "/")
        if not path:
            continue
        name = Path(path).name
        stem = Path(name).stem
        title = _clean_title(row["title"])
        if title:
            mapping[name] = title
            mapping[stem] = title
    return mapping


def _sort_time(value) -> float:
    if value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.timestamp()
    except (TypeError, ValueError):
        return 0.0


def _normalize_item(
    server: str,
    item: dict,
    library_title: str,
    db_titles: dict[str, str],
) -> dict | None:
    if server == "plex":
        item_id = str(item.get("ratingKey") or "")
        file_path = str(item.get("file") or "")
        current = _clean_title(item.get("title"))
        show = item.get("show") or ""
        season = item.get("season")
        episode = item.get("episode")
        added = item.get("addedAt")
    else:
        item_id = str(item.get("Id") or "")
        file_path = str(item.get("Path") or "")
        current = _clean_title(item.get("Name"))
        show = item.get("SeriesName") or ""
        season = item.get("ParentIndexNumber")
        episode = item.get("IndexNumber")
        added = item.get("DateCreated")

    if not item_id or not file_path:
        return None
    filename = Path(file_path.replace("\\", "/")).name
    if not filename or not _filter_name(filename):
        return None
    stem = Path(filename).stem

    proposed = db_titles.get(filename) or db_titles.get(stem)
    if not proposed:
        proposed = _parse_from_filename(stem)
    proposed = _clean_title(proposed) or ""

    generic = (
        not current
        or bool(_GENERIC_RE.fullmatch(current))
        or current.lower() in ("unknown", "untitled")
    )
    filelike = (
        current == stem
        or current == filename
        or bool(_EPISODE_MARKER_RE.search(current))
    )
    needs_update = bool(proposed) and (generic or filelike) and current != proposed
    if needs_update:
        reason = "Generic episode title" if generic else "Filename used as title"
        status = "needs_update"
    elif proposed:
        reason = ""
        status = "ok"
        # For a title that is already good, don't offer a different filename-
        # derived title as a replacement. The user can still edit it manually.
        proposed = current or proposed
    else:
        reason = "No title suggestion"
        status = "no_proposal"

    return {
        "id": item_id,
        "current_title": current,
        "proposed_title": proposed,
        "filename": filename,
        "file": file_path,
        "show": show,
        "season": season,
        "episode": episode,
        "library": library_title,
        "server": server,
        "added_at": added,
        "sort_time": _sort_time(added),
        "needs_update": needs_update,
        "status": status,
        "reason": reason,
    }


def _collect(server: str, settings: dict) -> dict:
    verify = bool(settings.get("media_tls_verify", False))
    db_titles = _db_title_map()
    items: list[dict] = []
    libraries: list[dict] = []

    if server == "plex":
        url = str(settings.get("plex_url") or "")
        token = str(settings.get("plex_token") or "")
        if not url or not token:
            raise NamingError("Plex is not configured.")
        info = media_servers.plex_test(url, token, verify=verify)
        section_map = {
            str(section.get("key")): section for section in info.get("sections", [])
        }
        selected = [str(x) for x in (settings.get("plex_sections") or [])]
        if not selected:
            selected = [
                key
                for key, section in section_map.items()
                if section.get("type") in ("show", "movie")
            ]
        if not selected:
            raise NamingError("No Plex YouTube library is selected.")
        for key in selected:
            section = section_map.get(key, {})
            title = section.get("title") or f"Plex library {key}"
            libraries.append({"key": key, "title": title})
            for item in media_servers.plex_list_episodes(
                url, token, key, verify=verify
            ):
                normalized = _normalize_item(server, item, title, db_titles)
                if normalized:
                    items.append(normalized)
    else:
        url = str(settings.get("jellyfin_url") or "")
        key = str(settings.get("jellyfin_api_key") or "")
        if not url or not key:
            raise NamingError("Jellyfin is not configured.")
        info = media_servers.jellyfin_test(url, key, verify=verify)
        section_map = {
            str(section.get("key")): section for section in info.get("sections", [])
        }
        selected = [str(x) for x in (settings.get("jellyfin_sections") or [])]
        if not selected:
            selected = [
                section_key
                for section_key, section in section_map.items()
                if section.get("type") in ("tvshows", "movies")
            ]
        if not selected:
            raise NamingError("No Jellyfin YouTube library is selected.")
        for section_key in selected:
            section = section_map.get(section_key, {})
            title = section.get("title") or f"Jellyfin library {section_key}"
            libraries.append({"key": section_key, "title": title})
            for item in media_servers.jellyfin_list_episodes(
                url, key, section_key, verify=verify
            ):
                normalized = _normalize_item(server, item, title, db_titles)
                if normalized:
                    items.append(normalized)

    items.sort(
        key=lambda item: (
            not item["needs_update"],
            -item["sort_time"],
            (item["current_title"] or "").lower(),
        )
    )
    return {
        "server": server,
        "libraries": libraries,
        "items": items,
        "generated_at": db.iso(),
        "total": len(items),
        "needs_update": sum(1 for item in items if item["needs_update"]),
    }


def get_data(server: str, settings: dict, force: bool = False) -> dict:
    key = _cache_key(server, settings)
    now = time.time()
    if not force:
        with _CACHE_LOCK:
            cached = _CACHE.get(key)
        if cached and now - cached[0] < _CACHE_TTL:
            return cached[1]
    data = _collect(server, settings)
    with _CACHE_LOCK:
        _CACHE[key] = (now, data)
    return data


def get_page(
    server: str,
    settings: dict,
    filter_mode: str = "needs",
    query: str = "",
    offset: int = 0,
    limit: int = 50,
    force: bool = False,
) -> dict:
    data = get_data(server, settings, force=force)
    items = data["items"]
    if filter_mode == "needs":
        filtered = [item for item in items if item["needs_update"]]
    elif filter_mode == "ok":
        filtered = [item for item in items if not item["needs_update"]]
    else:
        filtered = items
    query = (query or "").strip().lower()
    if query:
        filtered = [
            item
            for item in filtered
            if query in (item.get("current_title") or "").lower()
            or query in (item.get("proposed_title") or "").lower()
            or query in (item.get("filename") or "").lower()
            or query in (item.get("show") or "").lower()
        ]
    offset = max(0, int(offset or 0))
    limit = max(1, min(int(limit or 50), 250))
    return {
        "server": server,
        "libraries": data["libraries"],
        "items": filtered[offset : offset + limit],
        "offset": offset,
        "limit": limit,
        "matched": len(filtered),
        "total": data["total"],
        "needs_update": data["needs_update"],
        "generated_at": data["generated_at"],
    }


def apply_updates(
    server: str,
    settings: dict,
    items: list[dict],
    dry_run: bool = False,
) -> dict:
    if len(items) > 250:
        raise NamingError("Apply at most 250 titles at a time.")
    verify = bool(settings.get("media_tls_verify", False))
    if server == "plex":
        url = str(settings.get("plex_url") or "")
        token = str(settings.get("plex_token") or "")
    else:
        url = str(settings.get("jellyfin_url") or "")
        token = str(settings.get("jellyfin_api_key") or "")

    results = []
    seen: set[str] = set()
    updated = 0
    failed = 0
    for item in items:
        item_id = str(item.get("id") or "").strip()
        title = _clean_title(item.get("title"))
        if not item_id or not title or item_id in seen:
            failed += 1
            results.append({"id": item_id, "ok": False, "error": "Invalid id/title"})
            continue
        seen.add(item_id)
        if dry_run:
            results.append({"id": item_id, "title": title, "ok": True, "dry_run": True})
            updated += 1
            continue
        try:
            if server == "plex":
                media_servers.plex_set_episode_title(
                    url, token, item_id, title, verify=verify
                )
            else:
                media_servers.jellyfin_set_item_name(
                    url, token, item_id, title, verify=verify
                )
            updated += 1
            results.append({"id": item_id, "title": title, "ok": True})
        except Exception as exc:  # noqa: BLE001
            failed += 1
            log.warning("Could not rename %s item %s: %s", server, item_id, exc)
            results.append(
                {"id": item_id, "title": title, "ok": False, "error": str(exc)[:500]}
            )
    if not dry_run:
        invalidate_cache()
    return {
        "ok": failed == 0,
        "server": server,
        "updated": updated,
        "failed": failed,
        "dry_run": dry_run,
        "results": results,
    }
