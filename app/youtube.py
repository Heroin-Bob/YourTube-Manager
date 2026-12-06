"""YouTube helpers built around the yt-dlp binary plus a small channel search.

We deliberately shell out to yt-dlp instead of importing it as a Python module:
the standalone binary can update itself in place, and every operation always
uses the same freshly-updated version.
"""

from __future__ import annotations

import http.cookiejar
import json
import logging
import re
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx

from .config import COOKIES_DEFAULT, USER_AGENT, YTDLP_PATH

log = logging.getLogger(__name__)

YOUTUBE_BASE = "https://www.youtube.com"
_CACHE: dict[str, tuple[float, object]] = {}
_CACHE_LOCK = threading.Lock()


AUTH_COOKIE_NAMES = (
    "SID",
    "__Secure-1PSID",
    "__Secure-3PSID",
    "SAPISID",
    "__Secure-1PAPISID",
    "__Secure-3PAPISID",
    "LOGIN_INFO",
)


class YouTubeError(RuntimeError):
    pass


class YouTubeAuthError(YouTubeError):
    """Cookies were present but YouTube treated the request as signed out."""


def clear_cache() -> None:
    """Drop cached search/channel/subscription data (e.g. after cookie changes)."""
    with _CACHE_LOCK:
        _CACHE.clear()


# ---------------------------------------------------------------------------
# Generic helpers
# ---------------------------------------------------------------------------


def _cache_get(key: str, ttl: float):
    with _CACHE_LOCK:
        item = _CACHE.get(key)
    if not item:
        return None
    stamp, value = item
    if time.time() - stamp > ttl:
        return None
    return value


def _cache_set(key: str, value) -> None:
    with _CACHE_LOCK:
        _CACHE[key] = (time.time(), value)


def cookies_usable(path: str | Path | None) -> bool:
    if not path:
        return False
    try:
        p = Path(path)
        return p.is_file() and p.stat().st_size > 120
    except OSError:
        return False


def load_cookie_dict(path: str | Path | None) -> dict[str, str]:
    """Parse a Netscape cookies.txt file into a name -> value dict."""
    cookies: dict[str, str] = {}
    if not path:
        return cookies
    p = Path(path)
    if not p.exists():
        return cookies
    try:
        for line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line:
                continue
            if line.startswith("#HttpOnly_"):
                line = line[len("#HttpOnly_"):]
            elif line.startswith("#"):
                continue
            parts = line.split("\t")
            if len(parts) >= 7:
                cookies[parts[5]] = parts[6]
    except OSError:
        pass
    # Consent bypass for EU-style consent pages.
    cookies.setdefault("CONSENT", "YES+cb.20210328-17-p0.en+FX+000")
    cookies.setdefault("SOCS", "CAI")
    return cookies


def _load_cookie_jar(path: str | Path | None):
    """Load a Netscape cookie file into a domain-aware cookie jar.

    This preserves cookie domains/paths and supports browser-style
    ``#HttpOnly_`` lines.
    """
    if not path:
        return {}
    p = Path(path)
    if not p.is_file():
        return {}
    jar = http.cookiejar.MozillaCookieJar(str(p))
    try:
        jar.load(ignore_discard=True, ignore_expires=False)
    except (OSError, http.cookiejar.LoadError):
        return load_cookie_dict(p)
    existing = {cookie.name for cookie in jar}
    for name, value in (("CONSENT", "YES+cb.20210328-17-p0.en+FX+000"), ("SOCS", "CAI")):
        if name not in existing:
            jar.set_cookie(
                http.cookiejar.Cookie(
                    version=0,
                    name=name,
                    value=value,
                    port=None,
                    port_specified=False,
                    domain=".youtube.com",
                    domain_specified=True,
                    domain_initial_dot=True,
                    path="/",
                    path_specified=True,
                    secure=False,
                    expires=None,
                    discard=False,
                    comment=None,
                    comment_url=None,
                    rest={},
                )
            )
    return jar


def _base_args(cookies_path: str | Path | None) -> list[str]:
    args = [
        YTDLP_PATH,
        "--ignore-config",
        "--no-warnings",
        "--socket-timeout",
        "20",
        "--retries",
        "3",
    ]
    if cookies_usable(cookies_path):
        args += ["--cookies", str(cookies_path)]
    return args


def _run_json(args: list[str], timeout: int = 120) -> dict:
    cmd = _base_args(None) + args
    # Cookie args may already be provided by callers.
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise YouTubeError(f"yt-dlp timed out after {timeout}s") from exc
    except FileNotFoundError as exc:
        raise YouTubeError(f"yt-dlp binary not found at {YTDLP_PATH}") from exc

    if proc.returncode != 0:
        message = (proc.stderr or proc.stdout or "").strip().splitlines()
        tail = " / ".join(message[-4:]) or f"exit code {proc.returncode}"
        raise YouTubeError(tail)

    text = proc.stdout.strip()
    if not text:
        raise YouTubeError("yt-dlp returned no data")
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        raise YouTubeError(f"Could not parse yt-dlp output: {exc}") from exc


def _auth_cookie_state(path: str | Path | None) -> tuple[set[str], bool]:
    """Return valid auth cookie names and whether any auth cookie has expired."""
    valid: set[str] = set()
    expired = False
    if not path:
        return valid, expired
    p = Path(path)
    if not p.is_file():
        return valid, expired
    now = time.time()
    try:
        for line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line:
                continue
            # Browser exports mark HttpOnly cookies with a leading #HttpOnly_
            # rather than treating them as comments.
            if line.startswith("#HttpOnly_"):
                line = line[len("#HttpOnly_"):]
            elif line.startswith("#"):
                continue
            parts = line.split("\t")
            if len(parts) < 7 or parts[5] not in AUTH_COOKIE_NAMES:
                continue
            try:
                expires = float(parts[4])
            except ValueError:
                expires = 0
            if expires and expires < now:
                expired = True
            else:
                valid.add(parts[5])
    except OSError:
        pass
    return valid, expired


def _text(value) -> str:
    if not value:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        if "simpleText" in value:
            return value.get("simpleText") or ""
        if "runs" in value:
            return "".join(str(run.get("text", "")) for run in value.get("runs") or [])
        if "content" in value:
            return str(value.get("content") or "")
    return ""


def _https_url(url: str | None) -> str | None:
    if not url:
        return None
    value = str(url).strip()
    if value.startswith("//"):
        return "https:" + value
    if value.startswith("http://"):
        return "https://" + value[len("http://"):]
    return value


def _best_thumbnail(obj: dict) -> str | None:
    thumbs = obj.get("thumbnails")
    # Search-result renderers nest their thumbnails one level deeper.
    if not thumbs and isinstance(obj.get("thumbnail"), dict):
        thumbs = obj["thumbnail"].get("thumbnails")
    thumbs = thumbs or []
    if thumbs:
        # Prefer a reasonably sized image rather than the largest possible.
        ordered = sorted(
            [t for t in thumbs if isinstance(t, dict) and t.get("url")],
            key=lambda t: (t.get("width") or 0) * (t.get("height") or 0),
        )
        if ordered:
            for candidate in reversed(ordered):
                width = candidate.get("width") or 0
                if 100 <= width <= 640:
                    return _https_url(candidate["url"])
            return _https_url(ordered[-1]["url"])
    thumbnail = obj.get("thumbnail")
    if isinstance(thumbnail, str):
        return _https_url(thumbnail)
    return None


def normalize_channel_url(raw: str) -> str:
    value = (raw or "").strip()
    if not value:
        return value
    if value.startswith("@"):
        value = f"{YOUTUBE_BASE}/{value}"
    elif not re.match(r"^https?://", value, re.I):
        if value.upper().startswith("UC") and len(value) >= 20:
            value = f"{YOUTUBE_BASE}/channel/{value}"
        elif "youtube.com" in value or "youtu.be" in value:
            value = "https://" + value.lstrip("/")
        else:
            return value

    parsed = urlparse(value)
    host = (parsed.netloc or "").lower()
    if "youtube.com" not in host and "youtu.be" not in host:
        return value
    path = parsed.path.rstrip("/")
    if path in ("", "/"):
        return value
    if path.endswith(("/videos", "/shorts", "/streams", "/playlists")):
        return f"{YOUTUBE_BASE}{path}"
    if path.startswith(("/@", "/channel/", "/c/", "/user/")):
        return f"{YOUTUBE_BASE}{path}/videos"
    return f"{YOUTUBE_BASE}{path}"


def looks_like_channel_url(raw: str) -> bool:
    value = (raw or "").strip()
    if not value:
        return False
    if value.startswith("@") or re.fullmatch(r"UC[\w-]{20,}", value):
        return True
    if not re.match(r"^https?://", value, re.I) and "youtube.com" not in value:
        return False
    parsed = urlparse(value if "://" in value else "https://" + value)
    path = parsed.path.rstrip("/")
    if path.startswith(("/@", "/channel/", "/c/", "/user/")):
        return True
    return False


def looks_like_video_url(raw: str) -> bool:
    if not raw:
        return False
    parsed = urlparse(raw if "://" in raw else "https://" + raw)
    host = (parsed.netloc or "").lower()
    if "youtu.be" in host:
        return bool(parsed.path.strip("/"))
    if "youtube.com" in host:
        if parsed.path == "/watch":
            return "v" in parse_qs(parsed.query)
        if parsed.path.startswith(("/shorts/", "/live/", "/embed/")):
            return True
    return False


def derive_handle(url: str) -> str | None:
    parsed = urlparse(url)
    path = parsed.path.strip("/")
    if path.startswith("@"):
        return path.split("/")[0]
    return None


def video_url(video_id: str) -> str:
    return f"{YOUTUBE_BASE}/watch?v={video_id}"


# ---------------------------------------------------------------------------
# Channel resolution / listing
# ---------------------------------------------------------------------------


def resolve_channel(raw_url: str, cookies_path: str | None = None) -> dict:
    url = normalize_channel_url(raw_url)
    cache_key = f"channel:{url}"
    cached = _cache_get(cache_key, 600)
    if cached:
        return dict(cached)  # type: ignore[arg-type]

    args = [
        "--flat-playlist",
        "--playlist-end",
        "1",
        "--dump-single-json",
    ]
    if cookies_usable(cookies_path):
        args += ["--cookies", cookies_path]
    args.append(url)

    data = None
    last_error: Exception | None = None
    for attempt in (url, url.replace("/videos", "")):
        try:
            attempt_args = list(args)
            attempt_args[-1] = attempt
            data = _run_json(attempt_args, timeout=90)
            break
        except YouTubeError as exc:
            last_error = exc

    if data is None:
        # Fall back to a lightweight scrape of the channel page so users can
        # still add a channel even if yt-dlp has a bad day.
        scraped = _scrape_channel_header(url, cookies_path)
        if scraped:
            return scraped
        raise YouTubeError(f"Could not resolve channel: {last_error}")

    title = data.get("channel") or data.get("uploader") or data.get("title") or ""
    title = re.sub(r"\s+-\s+Videos$", "", title).strip()
    channel_id = data.get("channel_id")
    if not channel_id and str(data.get("id") or "").startswith("UC"):
        channel_id = data.get("id")
    result = {
        "url": url,
        "name": title or url,
        "channel_id": channel_id,
        "handle": data.get("uploader_id") or derive_handle(url),
        "thumbnail": _best_thumbnail(data),
        "description": data.get("description") or "",
        "subscriber_count": data.get("channel_follower_count"),
    }
    if result["handle"] and not str(result["handle"]).startswith("@"):
        result["handle"] = "@" + str(result["handle"])
    _cache_set(cache_key, dict(result))
    return result


def _scrape_channel_header(url: str, cookies_path: str | None = None) -> dict | None:
    try:
        cookies = load_cookie_dict(cookies_path or COOKIES_DEFAULT)
        response = httpx.get(
            url,
            headers={"User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9"},
            cookies=cookies,
            follow_redirects=True,
            timeout=20,
        )
        response.raise_for_status()
    except Exception:  # noqa: BLE001 - best effort fallback
        return None
    data = _parse_initial_data(response.text)
    if not data:
        return None
    meta = next(_find_key(data, "channelMetadataRenderer"), None)
    if not meta:
        return None
    return {
        "url": url,
        "name": meta.get("title") or url,
        "channel_id": meta.get("externalId"),
        "handle": derive_handle(url),
        "thumbnail": _best_thumbnail(meta)
        or _best_thumbnail(meta.get("avatar") or {}),
        "description": meta.get("description") or "",
        "subscriber_count": None,
    }


def fetch_channel_avatar(
    channel_id: str | None, cookies_path: str | None = None
) -> str | None:
    """Return a channel profile image URL using one lightweight HTML fetch."""
    channel_id = str(channel_id or "").strip()
    if not channel_id:
        return None
    cache_key = f"channel-avatar:{channel_id}"
    cached = _cache_get(cache_key, 86400)
    if cached:
        return str(cached)
    url = (
        channel_id
        if channel_id.startswith("http")
        else f"{YOUTUBE_BASE}/channel/{channel_id}"
    )
    data = _scrape_channel_header(url, cookies_path)
    thumbnail = (data or {}).get("thumbnail")
    if thumbnail:
        _cache_set(cache_key, thumbnail)
        return thumbnail
    return None


def list_channel_videos(
    channel_url: str,
    limit: int = 10,
    cookies_path: str | None = None,
) -> list[dict]:
    url = normalize_channel_url(channel_url)
    limit = max(1, min(int(limit or 10), 60))
    cache_key = f"list:{url}:{limit}"
    cached = _cache_get(cache_key, 120)
    if cached is not None:
        return list(cached)  # type: ignore[arg-type]

    args = [
        "--flat-playlist",
        "--playlist-end",
        str(limit),
        "--dump-single-json",
    ]
    if cookies_usable(cookies_path):
        args += ["--cookies", cookies_path]
    args.append(url)

    data = _run_json(args, timeout=150)
    entries = data.get("entries") or []
    results: list[dict] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        vid = entry.get("id") or ""
        if not vid or len(vid) > 20:
            continue
        if entry.get("live_status") in ("is_live", "is_upcoming"):
            continue
        upload_date = None
        timestamp = entry.get("timestamp") or entry.get("release_timestamp")
        if timestamp:
            try:
                upload_date = time.strftime("%Y%m%d", time.gmtime(int(timestamp)))
            except (ValueError, OSError):
                upload_date = None
        results.append(
            {
                "video_id": vid,
                "title": entry.get("title") or vid,
                "channel_name": entry.get("channel") or entry.get("uploader") or data.get("channel"),
                "url": video_url(vid),
                "thumbnail": _best_thumbnail(entry)
                or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                "duration": entry.get("duration"),
                "view_count": entry.get("view_count"),
                "upload_date": upload_date,
            }
        )
    _cache_set(cache_key, results)
    return results


# ---------------------------------------------------------------------------
# Search
# ---------------------------------------------------------------------------


def list_channel_entries(
    channel_url: str,
    limit: int | None = None,
    cookies_path: str | None = None,
) -> dict:
    """Return raw channel entries. With limit=None, enumerate the full channel."""
    url = normalize_channel_url(channel_url)
    args = [
        "--flat-playlist",
        "--dump-single-json",
        "--socket-timeout",
        "20",
        "--retries",
        "2",
    ]
    if limit:
        args += ["--playlist-end", str(max(1, int(limit)))]
    if cookies_usable(cookies_path):
        args += ["--cookies", str(cookies_path)]
    args.append(url)
    return _run_json(args, timeout=320)


def search_videos(
    query: str,
    limit: int = 20,
    cookies_path: str | None = None,
) -> list[dict]:
    query = (query or "").strip()
    if not query:
        return []
    limit = max(1, min(int(limit or 20), 40))
    cache_key = f"vsearch:{query.lower()}:{limit}"
    cached = _cache_get(cache_key, 300)
    if cached is not None:
        return list(cached)  # type: ignore[arg-type]

    args = [
        "--flat-playlist",
        "--dump-single-json",
    ]
    if cookies_usable(cookies_path):
        args += ["--cookies", cookies_path]
    args.append(f"ytsearch{limit}:{query}")

    data = _run_json(args, timeout=100)
    entries = data.get("entries") or []
    results: list[dict] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        vid = entry.get("id")
        if not vid:
            continue
        results.append(
            {
                "video_id": vid,
                "title": entry.get("title") or vid,
                "channel_name": entry.get("channel") or entry.get("uploader") or "",
                "url": video_url(vid),
                "thumbnail": _best_thumbnail(entry)
                or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                "duration": entry.get("duration"),
                "view_count": entry.get("view_count"),
                "upload_date": None,
                "live_status": entry.get("live_status"),
            }
        )
    _cache_set(cache_key, results)
    return results


_CHANNEL_CACHE: dict[tuple[str, str], tuple[float, list[dict], bool, str]] = {}
_CHANNEL_CACHE_LOCK = threading.Lock()
_CHANNEL_CACHE_TTL = 600
_CHANNEL_POPULAR_CAP = 2000


def _channel_video_item(entry: dict) -> dict | None:
    vid = entry.get("id") or ""
    if not vid or len(vid) > 20:
        return None
    return {
        "video_id": vid,
        "title": entry.get("title") or vid,
        "channel_name": entry.get("channel") or entry.get("uploader") or "",
        "url": video_url(vid),
        "thumbnail": _best_thumbnail(entry)
        or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        "duration": entry.get("duration"),
        "view_count": entry.get("view_count"),
        "upload_date": None,
        "live_status": entry.get("live_status"),
    }


def _channel_name(data: dict, url: str) -> str:
    return (
        data.get("channel")
        or data.get("uploader")
        or re.sub(r"\s+-\s+Videos$", "", data.get("title") or "").strip()
        or derive_handle(url)
        or url
    )


def _fetch_channel_entries(
    url: str, limit: int, cookies_path: str | Path | None
) -> dict:
    args = [
        "--flat-playlist",
        "--dump-single-json",
        "--playlist-end",
        str(max(1, limit)),
        "--socket-timeout",
        "20",
        "--retries",
        "2",
    ]
    if cookies_usable(cookies_path):
        args += ["--cookies", str(cookies_path)]
    args.append(url)
    return _run_json(args, timeout=220)


def channel_video_item(entry: dict) -> dict | None:
    """Public wrapper used by the backlog importer."""
    return _channel_video_item(entry)


def channel_videos_page(
    channel_url: str,
    sort: str = "newest",
    offset: int = 0,
    limit: int = 60,
    cookies_path: str | Path | None = None,
    refresh: bool = False,
) -> dict:
    """Return a page of a channel's videos, newest or by view count.

    Newest-first pages are fetched incrementally. Popularity sorting fetches up
    to a bounded set (the newest 2,000 videos) once, then sorts that set.
    """
    url = normalize_channel_url(channel_url)
    sort = sort if sort in ("newest", "popular", "least") else "newest"
    offset = max(0, int(offset or 0))
    limit = max(1, min(int(limit or 60), 120))
    cache_key = (url, "popular" if sort in ("popular", "least") else "newest")
    if refresh:
        with _CHANNEL_CACHE_LOCK:
            _CHANNEL_CACHE.pop(cache_key, None)

    now = time.time()
    with _CHANNEL_CACHE_LOCK:
        cached = _CHANNEL_CACHE.get(cache_key)

    if sort == "newest":
        target = offset + limit + 1
        entries: list[dict] = []
        complete = False
        channel_name = derive_handle(url) or url
        if cached and now - cached[0] < _CHANNEL_CACHE_TTL:
            _, entries, complete, channel_name = cached
        if not entries or (not complete and len(entries) < target):
            data = _fetch_channel_entries(url, target, cookies_path)
            entries = [
                entry for entry in (data.get("entries") or []) if isinstance(entry, dict)
            ]
            complete = len(entries) < target
            channel_name = _channel_name(data, url)
            with _CHANNEL_CACHE_LOCK:
                _CHANNEL_CACHE[cache_key] = (now, entries, complete, channel_name)
        page_entries = entries[offset : offset + limit]
        has_more = (not complete) or (offset + limit < len(entries))
        limited = False
        total_loaded = len(entries)
    else:
        entries = []
        complete = False
        channel_name = derive_handle(url) or url
        if cached and now - cached[0] < _CHANNEL_CACHE_TTL:
            _, entries, complete, channel_name = cached
        else:
            data = _fetch_channel_entries(
                url, _CHANNEL_POPULAR_CAP + 1, cookies_path
            )
            entries = [
                entry for entry in (data.get("entries") or []) if isinstance(entry, dict)
            ]
            complete = len(entries) <= _CHANNEL_POPULAR_CAP
            if not complete:
                entries = entries[:_CHANNEL_POPULAR_CAP]
            channel_name = _channel_name(data, url)
            with _CHANNEL_CACHE_LOCK:
                _CHANNEL_CACHE[cache_key] = (now, entries, complete, channel_name)
        items = [
            item
            for item in (_channel_video_item(entry) for entry in entries)
            if item
        ]
        if sort == "popular":
            items.sort(
                key=lambda item: (
                    item.get("view_count") is None,
                    -(item.get("view_count") or 0),
                )
            )
        else:
            items.sort(
                key=lambda item: (
                    item.get("view_count") is None,
                    item.get("view_count") or 0,
                )
            )
        page_entries = items[offset : offset + limit]
        has_more = offset + limit < len(items)
        limited = not complete
        total_loaded = len(items)
        return {
            "url": url,
            "channel_name": channel_name,
            "sort": sort,
            "offset": offset,
            "limit": limit,
            "items": [
                {**item, "duration_text": duration_text(item.get("duration"))}
                for item in page_entries
            ],
            "has_more": has_more,
            "limited": limited,
            "total_loaded": total_loaded,
            "complete": complete,
        }

    items = [
        item
        for item in (_channel_video_item(entry) for entry in page_entries)
        if item
    ]
    return {
        "url": url,
        "channel_name": channel_name,
        "sort": sort,
        "offset": offset,
        "limit": limit,
        "items": [
            {**item, "duration_text": duration_text(item.get("duration"))}
            for item in items
        ],
        "has_more": has_more,
        "limited": limited,
        "total_loaded": total_loaded,
        "complete": complete,
    }


def search_channels(
    query: str,
    limit: int = 12,
    cookies_path: str | None = None,
) -> list[dict]:
    query = (query or "").strip()
    if not query:
        return []

    # If the user pasted a channel URL/handle, resolve it directly.
    if looks_like_channel_url(query):
        try:
            info = resolve_channel(query, cookies_path)
            info["subscriber_text"] = ""
            info["video_text"] = ""
            return [info]
        except YouTubeError:
            pass

    cache_key = f"csearch:{query.lower()}:{limit}"
    cached = _cache_get(cache_key, 300)
    if cached is not None:
        return list(cached)  # type: ignore[arg-type]

    cookies = load_cookie_dict(cookies_path or COOKIES_DEFAULT)
    params = {
        "search_query": query,
        "sp": "EgIQAg%3D%3D",  # filter: channels
        "hl": "en",
        "gl": "US",
    }
    try:
        response = httpx.get(
            f"{YOUTUBE_BASE}/results",
            params=params,
            headers={"User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9"},
            cookies=cookies,
            follow_redirects=True,
            timeout=25,
        )
        response.raise_for_status()
    except httpx.HTTPError as exc:
        raise YouTubeError(f"YouTube channel search failed: {exc}") from exc

    data = _parse_initial_data(response.text)
    if not data:
        raise YouTubeError("YouTube returned an unexpected search page")

    results: list[dict] = []
    seen: set[str] = set()
    for renderer in _find_key(data, "channelRenderer"):
        if not isinstance(renderer, dict):
            continue
        channel_id = renderer.get("channelId")
        if not channel_id or channel_id in seen:
            continue
        seen.add(channel_id)
        title = _text(renderer.get("title"))
        nav = renderer.get("navigationEndpoint") or {}
        browse = nav.get("browseEndpoint") or {}
        canonical = browse.get("canonicalBaseUrl") or ""
        if canonical:
            url = normalize_channel_url(YOUTUBE_BASE + canonical)
        else:
            url = normalize_channel_url(f"{YOUTUBE_BASE}/channel/{channel_id}")
        subscriber_text = _text(renderer.get("subscriberCountText"))
        video_text = _text(renderer.get("videoCountText"))
        # YouTube sometimes puts the @handle in videoCountText and the
        # subscriber count in subscriberCountText.
        if subscriber_text.startswith("@") and "subscriber" in video_text.lower():
            subscriber_text, video_text = video_text, subscriber_text
        results.append(
            {
                "url": url,
                "name": title or channel_id,
                "channel_id": channel_id,
                "handle": canonical.split("/")[1] if canonical.startswith("/@") else None,
                "thumbnail": _best_thumbnail(renderer),
                "description": _text(renderer.get("descriptionSnippet")),
                "subscriber_text": subscriber_text,
                "video_text": video_text,
                "subscriber_count": None,
            }
        )
        if len(results) >= limit:
            break

    _cache_set(cache_key, results)
    return results


# ---------------------------------------------------------------------------
# Signed-in account / subscriptions
# ---------------------------------------------------------------------------


def _channel_from_renderer(renderer: dict) -> dict | None:
    channel_id = renderer.get("channelId")
    if not channel_id:
        return None
    title = _text(renderer.get("title")) or channel_id
    navigation = renderer.get("navigationEndpoint") or {}
    browse = navigation.get("browseEndpoint") or {}
    canonical = browse.get("canonicalBaseUrl") or ""
    if not canonical:
        canonical = (
            (navigation.get("commandMetadata") or {})
            .get("webCommandMetadata", {})
            .get("url", "")
        )
    if canonical.startswith("/"):
        url = normalize_channel_url(YOUTUBE_BASE + canonical)
    else:
        url = normalize_channel_url(f"{YOUTUBE_BASE}/channel/{channel_id}")

    handle = None
    for candidate in (canonical, browse.get("canonicalBaseUrl") or ""):
        if candidate.startswith("/@"):
            handle = candidate.split("/")[1]
            break
    if not handle:
        handle = derive_handle(url)

    subscriber_text = _text(renderer.get("subscriberCountText"))
    video_text = _text(renderer.get("videoCountText"))
    if subscriber_text.startswith("@") and "subscriber" in video_text.lower():
        subscriber_text, video_text = video_text, subscriber_text

    return {
        "url": url,
        "name": title,
        "channel_id": channel_id,
        "handle": handle,
        "thumbnail": _best_thumbnail(renderer),
        "description": _text(renderer.get("descriptionSnippet")) or "",
        "subscriber_text": subscriber_text,
        "video_text": video_text,
    }


def _subscriptions_via_ytdlp(
    cookies_path: str | Path, playlist_end: int = 1000
) -> list[dict]:
    """Use yt-dlp itself so its robust cookie handling does the hard work.

    Depending on the account/layout YouTube may return either channel entries or
    a feed of recent videos. Both are reduced to a unique channel list.
    """
    cmd = [
        YTDLP_PATH,
        "--ignore-config",
        "--no-colors",
        "--socket-timeout",
        "20",
        "--retries",
        "2",
        "--flat-playlist",
        "--dump-single-json",
        "--playlist-end",
        str(max(1, playlist_end)),
        "--cookies",
        str(cookies_path),
        f"{YOUTUBE_BASE}/feed/subscriptions",
    ]
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=90,
        )
    except subprocess.TimeoutExpired as exc:
        raise YouTubeError(
            "Subscription discovery timed out. Try fresh cookies or a smaller "
            "number of subscriptions."
        ) from exc
    except OSError as exc:
        raise YouTubeError(f"Could not run yt-dlp: {exc}") from exc

    stderr = proc.stderr or ""
    lower = stderr.lower()
    if "cookies are no longer valid" in lower or "rotated" in lower:
        raise YouTubeAuthError(
            "YouTube reports that the cookies are no longer valid (they were "
            "rotated or expired). Export fresh cookies and add them again."
        )
    if proc.returncode != 0:
        tail = " / ".join(stderr.strip().splitlines()[-4:]) or f"exit code {proc.returncode}"
        raise YouTubeError(f"yt-dlp could not read subscriptions: {tail}")

    try:
        data = json.loads((proc.stdout or "").strip() or "{}")
    except json.JSONDecodeError as exc:
        raise YouTubeError(f"Could not parse yt-dlp subscription output: {exc}") from exc

    results: list[dict] = []
    seen: set[str] = set()
    for entry in data.get("entries") or []:
        if not isinstance(entry, dict):
            continue
        entry_id = str(entry.get("id") or "")
        channel_id = str(entry.get("channel_id") or "")
        if not channel_id.startswith("UC") and entry_id.startswith("UC"):
            channel_id = entry_id
        if not channel_id.startswith("UC") or channel_id in seen:
            continue
        seen.add(channel_id)
        name = (
            entry.get("channel")
            or entry.get("uploader")
            or entry.get("title")
            or channel_id
        )
        handle = entry.get("uploader_id") or entry.get("channel_handle")
        if handle and not str(handle).startswith("@"):
            handle = None
        results.append(
            {
                "url": normalize_channel_url(
                    f"{YOUTUBE_BASE}/channel/{channel_id}/videos"
                ),
                "name": name,
                "channel_id": channel_id,
                "handle": handle,
                "thumbnail": None,
                "description": "",
                "subscriber_text": "",
                "video_text": "",
            }
        )
    return results


def _subscriptions_via_http(cookies_path: str | Path) -> list[dict]:
    """Read rich channel metadata from the subscriptions page."""
    cookies = _load_cookie_jar(cookies_path)
    headers = {
        "User-Agent": USER_AGENT,
        "Accept-Language": "en-US,en;q=0.9",
    }
    try:
        response = httpx.get(
            f"{YOUTUBE_BASE}/feed/subscriptions",
            headers=headers,
            cookies=cookies,
            follow_redirects=True,
            timeout=20,
        )
        response.raise_for_status()
    except httpx.HTTPError as exc:
        raise YouTubeError(f"Could not load YouTube subscriptions: {exc}") from exc

    if "accounts.google.com" in str(response.url):
        raise YouTubeAuthError(
            "YouTube redirected to a sign-in page. The cookies have expired or "
            "were rotated; export fresh cookies."
        )

    data = _parse_initial_data(response.text)
    if not data:
        raise YouTubeError(
            "YouTube returned an unexpected page. Try refreshing your cookies."
        )

    results: list[dict] = []
    seen: set[str] = set()
    renderers = list(_find_key(data, "gridChannelRenderer"))
    renderers += list(_find_key(data, "channelRenderer"))
    for renderer in renderers:
        if not isinstance(renderer, dict):
            continue
        channel = _channel_from_renderer(renderer)
        if not channel or channel["channel_id"] in seen:
            continue
        seen.add(channel["channel_id"])
        results.append(channel)

    if not results:
        lower = response.text.lower()
        if "backgroundpromorenderer" in lower or "signinendpoint" in lower:
            raise YouTubeAuthError(
                "YouTube returned a signed-out page. The cookies have likely "
                "been rotated or expired; export fresh cookies."
            )
    return results


def _http_auth_check(cookies_path: str | Path) -> tuple[bool | None, int | None, str | None]:
    """Fast login check that does not enumerate the whole subscription feed."""
    cookies = _load_cookie_jar(cookies_path)
    try:
        response = httpx.get(
            f"{YOUTUBE_BASE}/feed/subscriptions",
            headers={
                "User-Agent": USER_AGENT,
                "Accept-Language": "en-US,en;q=0.9",
            },
            cookies=cookies,
            follow_redirects=True,
            timeout=20,
        )
        response.raise_for_status()
    except httpx.HTTPError as exc:
        return None, None, f"Could not reach YouTube: {exc}"

    if "accounts.google.com" in str(response.url):
        return False, None, "YouTube redirected to a sign-in page"

    data = _parse_initial_data(response.text)
    if not data:
        return None, None, "YouTube returned an unexpected page"

    channels: dict[str, dict] = {}
    renderers = list(_find_key(data, "gridChannelRenderer"))
    renderers += list(_find_key(data, "channelRenderer"))
    for renderer in renderers:
        if isinstance(renderer, dict):
            channel = _channel_from_renderer(renderer)
            if channel:
                channels[channel["channel_id"]] = channel
    if channels:
        return True, len(channels), None

    lower = response.text.lower()
    if "backgroundpromorenderer" in lower or "signinendpoint" in lower:
        return False, None, "YouTube returned a signed-out page"
    if "videorenderer" in lower or "richitemrenderer" in lower:
        return True, None, None
    return None, None, "Could not determine login state"


def fetch_subscriptions(
    cookies_path: str | Path | None,
    force: bool = False,
) -> list[dict]:
    """Read the signed-in user's subscription channels from YouTube.

    The web page is tried first because it is fast and includes thumbnails and
    stats. If that fails, yt-dlp's authenticated subscription feed is used as a
    fallback (which also works when YouTube serves a different page layout).
    """
    if not cookies_usable(cookies_path):
        raise YouTubeError(
            "No usable YouTube cookies are configured. Sign in and upload a cookies.txt file first."
        )
    cache_key = f"subscriptions:{cookies_path}"
    if not force:
        cached = _cache_get(cache_key, 120)
        if cached is not None:
            return list(cached)  # type: ignore[arg-type]

    ytdlp_results: list[dict] = []
    ytdlp_error: YouTubeError | None = None
    try:
        ytdlp_results = _subscriptions_via_ytdlp(cookies_path, playlist_end=1000)
    except YouTubeError as exc:
        ytdlp_error = exc

    http_results: list[dict] = []
    http_error: YouTubeError | None = None
    try:
        http_results = _subscriptions_via_http(cookies_path)
    except YouTubeError as exc:
        http_error = exc

    if ytdlp_results:
        # yt-dlp tends to return the complete list; enrich it with the richer
        # metadata from the web page where available.
        merged = {item["channel_id"]: item for item in ytdlp_results}
        for item in http_results:
            existing = merged.get(item["channel_id"])
            if existing:
                for key in (
                    "name",
                    "handle",
                    "thumbnail",
                    "description",
                    "subscriber_text",
                    "video_text",
                ):
                    if item.get(key):
                        existing[key] = item[key]
                if item.get("url"):
                    existing["url"] = item["url"]
            else:
                merged[item["channel_id"]] = item
        results = list(merged.values())
    elif http_results:
        results = http_results
    else:
        if isinstance(http_error, YouTubeAuthError):
            message = str(http_error)
        elif isinstance(ytdlp_error, YouTubeAuthError):
            message = str(ytdlp_error)
        else:
            message = (
                "YouTube did not return any subscription channels. Check that the "
                "cookies are fresh and belong to the account with your "
                "subscriptions."
            )
        details = []
        if http_error:
            details.append(f"web: {http_error}")
        if ytdlp_error:
            details.append(f"yt-dlp: {ytdlp_error}")
        if details:
            message += " (" + "; ".join(details) + ")"
        raise YouTubeError(message)

    results.sort(key=lambda item: (item.get("name") or "").lower())
    _cache_set(cache_key, results)
    return results


def cookie_status(cookies_path: str | Path | None) -> dict:
    """Lightweight cookie-file status, without making a network request."""
    usable = cookies_usable(cookies_path)
    valid_auth, expired = _auth_cookie_state(cookies_path)
    cookies = load_cookie_dict(cookies_path)
    updated_at = ""
    if usable and cookies_path:
        try:
            updated_at = datetime.fromtimestamp(
                Path(cookies_path).stat().st_mtime, timezone.utc
            ).isoformat(timespec="seconds")
        except OSError:
            updated_at = ""
    return {
        "present": usable,
        "loaded": bool(cookies),
        "has_auth_cookies": bool(valid_auth),
        "auth_cookie_count": len(valid_auth),
        "expired": expired,
        "cookie_count": len(cookies),
        "updated_at": updated_at,
        "needs_refresh": bool(expired or (cookies and not valid_auth)),
    }


def login_status(cookies_path: str | Path | None) -> dict:
    """Report whether the stored cookies represent a valid YouTube login."""
    usable = cookies_usable(cookies_path)
    valid_auth, expired = _auth_cookie_state(cookies_path)
    cookies = load_cookie_dict(cookies_path)
    base = {
        "signed_in": False,
        "verified": False,
        "has_auth_cookies": bool(valid_auth),
        "auth_cookie_names": sorted(valid_auth),
        "expired_auth_cookies": expired,
        "cookie_count": len(cookies),
        "cookies_present": usable,
        "subscriptions_count": None,
    }
    if not usable or not valid_auth:
        if expired:
            base["error"] = "The stored YouTube login cookies have expired."
        elif cookies:
            base["error"] = (
                f"{len(cookies)} cookies were loaded, but no YouTube login cookies "
                "(SID/SAPISID/LOGIN_INFO) were found. The export probably omitted "
                "HttpOnly cookies. Re-export with HttpOnly cookies included."
            )
        return base

    signed_in, page_count, reason = _http_auth_check(cookies_path)
    cached = _cache_get(f"subscriptions:{cookies_path}", 300)
    if signed_in:
        base.update(
            {
                "signed_in": True,
                "verified": True,
                "subscriptions_count": (
                    len(cached) if cached is not None else page_count
                ),
            }
        )
        return base
    if signed_in is False:
        base["error"] = (
            "YouTube returned a signed-out page. The cookies were likely rotated "
            "or expired — export fresh cookies while signed in and add them again."
        )
        return base

    # Fall back to a very small yt-dlp check when the page is ambiguous.
    try:
        quick = _subscriptions_via_ytdlp(cookies_path, playlist_end=2)
    except YouTubeError as exc:
        base["error"] = str(exc)
        return base
    if quick:
        base.update(
            {
                "signed_in": True,
                "verified": True,
                "subscriptions_count": len(cached) if cached is not None else None,
            }
        )
    else:
        base["error"] = reason or "Could not verify the YouTube login."
    return base


# ---------------------------------------------------------------------------
# ytInitialData parsing
# ---------------------------------------------------------------------------


def _parse_initial_data(html: str) -> dict | None:
    for marker in ("ytInitialData", "ytInitialDataConfig"):
        index = html.find(marker)
        if index == -1:
            continue
        brace = html.find("{", index)
        if brace == -1:
            continue
        try:
            value, _ = json.JSONDecoder().raw_decode(html[brace:])
            if isinstance(value, dict):
                return value
        except json.JSONDecodeError:
            continue
    return None


def _find_key(obj, key: str):
    if isinstance(obj, dict):
        for k, value in obj.items():
            if k == key:
                yield value
            yield from _find_key(value, key)
    elif isinstance(obj, list):
        for item in obj:
            yield from _find_key(item, key)


def duration_text(seconds) -> str:
    try:
        seconds = int(seconds)
    except (TypeError, ValueError):
        return ""
    if seconds <= 0:
        return ""
    hours, rem = divmod(seconds, 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"
