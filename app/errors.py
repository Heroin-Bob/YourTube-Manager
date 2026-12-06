"""Turn raw yt-dlp output into a short, user-facing failure reason."""

from __future__ import annotations

import re

_RULES: list[tuple[tuple[str, ...], str]] = [
    (
        (
            "members-only",
            "members only",
            "join this channel",
            "available to this channel's members",
            "channel's members",
        ),
        "Download failed: this video is members only",
    ),
    (
        (
            "age-restricted",
            "age restricted",
            "confirm your age",
            "inappropriate for some users",
            "age-gate",
        ),
        "Download failed: this content is age restricted",
    ),
    (
        ("private video", "this video is private"),
        "Download failed: this video is private",
    ),
    (
        (
            "copyright",
            "copyright claim",
            "blocked on copyright grounds",
        ),
        "Download failed: this video is unavailable due to a copyright claim",
    ),
    (
        (
            "not available in your country",
            "blocked it in your country",
            "geo restriction",
            "geo-restricted",
            "georestricted",
        ),
        "Download failed: this video is region locked",
    ),
    (
        (
            "sign in to confirm you're not a bot",
            "sign in to confirm you’re not a bot",
            "confirm you're not a bot",
            "confirm you’re not a bot",
            "bot check",
        ),
        "Download failed: YouTube requires sign-in to verify this request",
    ),
    (
        ("http error 403", "403 forbidden"),
        "Download failed: YouTube refused the request (HTTP 403)",
    ),
    (
        ("http error 404", "http error 410", "video not found"),
        "Download failed: video not found",
    ),
    (
        (
            "video unavailable",
            "no longer available",
            "removed by the uploader",
            "has been removed",
            "this video is unavailable",
        ),
        "Download failed: this video is unavailable",
    ),
    (
        ("no space left", "disk full", "not enough space"),
        "Download failed: not enough disk space",
    ),
    (
        ("permission denied", "errno 13", "errno 21"),
        "Download failed: permission denied writing the file",
    ),
    (
        (
            "connection reset",
            "connection refused",
            "connection aborted",
            "timed out",
            "timeout",
            "temporary failure",
            "name resolution",
            "getaddrinfo",
            "network is unreachable",
            "remote end closed",
            "ssl",
        ),
        "Download failed: lost network connection",
    ),
    (
        (
            "requested format is not available",
            "requested format not available",
            "format is not available",
        ),
        "Download failed: requested format is unavailable",
    ),
    (
        ("ffmpeg", "postprocessing", "post-processing"),
        "Download failed: processing the video failed",
    ),
    (
        ("unable to extract", "unsupported url", "no video formats"),
        "Download failed: could not extract the video",
    ),
    (
        ("interrupted by application restart",),
        "Download failed: interrupted by an application restart",
    ),
]


def summarize_download_error(text: str | None) -> str:
    raw = (text or "").strip()
    if not raw:
        return "Download failed: unknown error"
    lowered = raw.lower()
    for markers, summary in _RULES:
        if any(marker in lowered for marker in markers):
            return summary

    reason = ""
    for line in reversed(raw.splitlines()):
        match = re.search(r"ERROR:\s*(.+)$", line, re.IGNORECASE)
        if match:
            reason = match.group(1).strip()
            break
    if not reason:
        reason = raw.splitlines()[-1].strip()
    reason = re.sub(r"^\[[^\]]+\]\s*", "", reason)
    reason = re.sub(r"^[A-Za-z0-9_-]{11}:\s*", "", reason)
    reason = reason.strip(" .")
    if not reason:
        return "Download failed: unknown error"
    return f"Download failed: {reason[:220]}"
