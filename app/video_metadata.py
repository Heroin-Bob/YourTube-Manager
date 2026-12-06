"""Lightweight YouTube metadata fetcher used for date-filtered backlogs."""

from __future__ import annotations

import json
import logging
import re
import threading
import time

import httpx

from .config import USER_AGENT

log = logging.getLogger(__name__)

_CONTEXT: tuple[float | None, str | None, str | None] = (None, None, None)
_CONTEXT_LOCK = threading.Lock()


def _upload_date(value) -> str | None:
    if not value:
        return None
    text = str(value).strip()
    try:
        # Publish dates are ISO 8601 and look like 2026-11-22T15:00:36-08:00.
        match = re.match(r"(\d{4})-(\d{2})-(\d{2})", text)
        if match:
            return "".join(match.groups())
    except (TypeError, ValueError):
        pass
    return None


def get_context(cookies: dict) -> tuple[str | None, str | None]:
    global _CONTEXT
    now = time.time()
    with _CONTEXT_LOCK:
        at, key, version = _CONTEXT
        if key and version and at and now - at < 3600:
            return key, version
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
            key = key_match.group(1)
            version = version_match.group(1) if version_match else "2.20260101.00.00"
            with _CONTEXT_LOCK:
                _CONTEXT = (now, key, version)
            return key, version
    except httpx.HTTPError as exc:
        log.warning("Could not fetch YouTube JS context: %s", exc)
    return None, None


def fetch_metadata(
    video_id: str, cookies: dict, context: tuple[str | None, str | None]
) -> dict:
    title = channel = channel_id = upload_date = thumbnail = None
    duration = view_count = None
    error = None
    try:
        with httpx.Client(
            timeout=25, follow_redirects=True, headers={"User-Agent": USER_AGENT}
        ) as client:
            key, version = context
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
                response = client.post(
                    f"https://www.youtube.com/youtubei/v1/player?key={key}",
                    json=payload,
                    headers={
                        "Accept-Language": "en-US,en;q=0.9",
                        "Content-Type": "application/json",
                        "X-YouTube-Client-Name": "1",
                        "X-YouTube-Client-Version": version,
                        "Origin": "https://www.youtube.com",
                        "Referer": "https://www.youtube.com/",
                    },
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
                    title = (details.get("title") or "").strip() or None
                    channel = (details.get("author") or "").strip() or None
                    channel_id = details.get("channelId")
                    try:
                        duration = int(details.get("lengthSeconds") or 0) or None
                    except (TypeError, ValueError):
                        duration = None
                    try:
                        view_count = int(details.get("viewCount")) if details.get("viewCount") is not None else None
                    except (TypeError, ValueError):
                        view_count = None
                    thumbs = (details.get("thumbnail") or {}).get("thumbnails") or []
                    if thumbs:
                        thumbnail = thumbs[-1].get("url")
                    upload_date = _upload_date(
                        micro.get("publishDate") or micro.get("uploadDate")
                    )
            if not title:
                response = client.get(
                    f"https://www.youtube.com/watch?v={video_id}", cookies=cookies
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
                        title = (details.get("title") or "").strip() or None
                        channel = (details.get("author") or "").strip() or None
                        channel_id = details.get("channelId")
                        try:
                            duration = int(details.get("lengthSeconds") or 0) or None
                        except (TypeError, ValueError):
                            duration = None
                        try:
                            view_count = int(details.get("viewCount")) if details.get("viewCount") is not None else None
                        except (TypeError, ValueError):
                            view_count = None
                        thumbs = (details.get("thumbnail") or {}).get("thumbnails") or []
                        if thumbs:
                            thumbnail = thumbs[-1].get("url")
                        upload_date = _upload_date(
                            micro.get("publishDate") or micro.get("uploadDate")
                        )
            if not title:
                response = client.get(
                    "https://www.youtube.com/oembed",
                    params={
                        "url": f"https://www.youtube.com/watch?v={video_id}",
                        "format": "json",
                    },
                )
                if response.status_code == 200:
                    data = response.json()
                    title = (data.get("title") or "").strip() or None
                    channel = (data.get("author_name") or "").strip() or None
    except Exception as exc:  # noqa: BLE001
        error = f"{type(exc).__name__}: {exc}"

    return {
        "video_id": video_id,
        "title": title,
        "channel_id": channel_id,
        "channel_name": channel,
        "upload_date": upload_date,
        "duration": duration,
        "view_count": view_count,
        "thumbnail": thumbnail,
        "error": error if not title else None,
    }
