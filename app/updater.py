"""yt-dlp version checking and self-update."""

from __future__ import annotations

import logging
import os
import re
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import httpx

from .config import CONFIG_DIR, USER_AGENT, YTDLP_PATH

log = logging.getLogger(__name__)

RELEASE_API = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest"
_LATEST_CACHE: dict[str, object] = {"at": 0.0, "tag": None}
_CURRENT_CACHE: dict[str, object] = {"at": 0.0, "version": None}
_CACHE_LOCK = threading.Lock()
_UPDATE_LOCK = threading.Lock()


class UpdateError(RuntimeError):
    pass


def current_version(force: bool = False) -> str:
    with _CACHE_LOCK:
        if (
            not force
            and _CURRENT_CACHE.get("version")
            and time.time() - float(_CURRENT_CACHE.get("at") or 0) < 60
        ):
            return str(_CURRENT_CACHE["version"])
    version = "unknown"
    try:
        proc = subprocess.run(
            [YTDLP_PATH, "--version"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            version = proc.stdout.strip().splitlines()[0]
    except (OSError, subprocess.SubprocessError):
        pass
    with _CACHE_LOCK:
        _CURRENT_CACHE["at"] = time.time()
        _CURRENT_CACHE["version"] = version
    return version


def latest_version(force: bool = False) -> str:
    with _CACHE_LOCK:
        fresh = time.time() - float(_LATEST_CACHE.get("at") or 0) < 3600
        if not force and fresh and _LATEST_CACHE.get("tag"):
            return str(_LATEST_CACHE["tag"])
    try:
        response = httpx.get(
            RELEASE_API,
            headers={"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"},
            timeout=20,
        )
        response.raise_for_status()
        tag = (response.json().get("tag_name") or "").strip()
        if not tag:
            raise UpdateError("GitHub release has no tag")
    except (httpx.HTTPError, ValueError, UpdateError) as exc:
        log.warning("Could not check latest yt-dlp version: %s", exc)
        return str(_LATEST_CACHE.get("tag") or "")
    with _CACHE_LOCK:
        _LATEST_CACHE["at"] = time.time()
        _LATEST_CACHE["tag"] = tag
    return tag


def _version_key(version: str) -> tuple:
    """Turn 2026.11.23 into a sortable tuple. Nightly suffixes sort after."""
    numbers = re.findall(r"\d+", version)
    key = tuple(int(n) for n in numbers[:4])
    return key


def is_newer(candidate: str, current: str) -> bool:
    try:
        return bool(candidate) and _version_key(candidate) > _version_key(current)
    except Exception:  # noqa: BLE001
        return bool(candidate) and candidate != current


def check(force: bool = False) -> dict:
    current = current_version(force=True)
    latest = latest_version(force=force)
    available = is_newer(latest, current)
    return {
        "current": current,
        "latest": latest,
        "update_available": available,
        "binary": YTDLP_PATH,
    }


def _download_and_replace(tag: str) -> str:
    """Fallback for binaries that cannot self-update (e.g. pip wrappers)."""
    url = (
        "https://github.com/yt-dlp/yt-dlp/releases/download/"
        f"{tag}/yt-dlp_linux"
    )
    target = Path(YTDLP_PATH)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix="yt-dlp-", dir=str(target.parent))
    os.close(fd)
    try:
        with httpx.stream(
            "GET",
            url,
            headers={"User-Agent": USER_AGENT},
            follow_redirects=True,
            timeout=120,
        ) as response:
            response.raise_for_status()
            with open(temp_name, "wb") as handle:
                for chunk in response.iter_bytes(1024 * 256):
                    handle.write(chunk)
        os.chmod(temp_name, 0o755)
        os.replace(temp_name, target)
    finally:
        if os.path.exists(temp_name):
            try:
                os.unlink(temp_name)
            except OSError:
                pass
    return current_version(force=True)


def run_update() -> dict:
    """Update the standalone yt-dlp binary and return a result summary."""
    if not _UPDATE_LOCK.acquire(blocking=False):
        raise UpdateError("An update is already running")
    try:
        before = current_version()
        output = ""
        self_update_ok = False
        try:
            proc = subprocess.run(
                [YTDLP_PATH, "-U"],
                capture_output=True,
                text=True,
                timeout=300,
            )
            output = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
            self_update_ok = proc.returncode == 0
        except (OSError, subprocess.SubprocessError) as exc:
            output = str(exc)

        after = current_version(force=True)
        if not self_update_ok or after == before:
            target = latest_version(force=True)
            if target and is_newer(target, before):
                output += "\nSelf-update unavailable; downloading release binary..."
                after = _download_and_replace(target)
                self_update_ok = True

        return {
            "ok": self_update_ok and after != "unknown",
            "before": before,
            "after": after,
            "output": output[-6000:],
        }
    finally:
        _UPDATE_LOCK.release()
