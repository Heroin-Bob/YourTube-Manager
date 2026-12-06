"""Runtime configuration for YT-DLP EZ Manager."""

from __future__ import annotations

import os
from pathlib import Path

APP_NAME = "YT-DLP EZ Manager"

# Where persistent application state lives (database, cookies, archive).
CONFIG_DIR = Path(os.environ.get("CONFIG_DIR", "/config")).expanduser()

# Default media destination. Can be changed from the web UI at runtime.
DEFAULT_DOWNLOAD_DIR = os.environ.get("DOWNLOAD_DIR", "/downloads")

# Official standalone yt-dlp binary. We use the standalone build so it can
# update itself with `yt-dlp -U` inside the container.
YTDLP_PATH = os.environ.get("YTDLP_PATH", "/opt/yt-dlp/yt-dlp")

DB_PATH = CONFIG_DIR / "manager.db"
ARCHIVE_DEFAULT = CONFIG_DIR / "archive.txt"
COOKIES_DEFAULT = CONFIG_DIR / "cookies.txt"

# Optional single-password protection (HTTP Basic). Empty = no auth.
AUTH_PASSWORD = os.environ.get("AUTH_PASSWORD", "").strip()

TIMEZONE = os.environ.get("TZ", "UTC")

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def ensure_dirs() -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
