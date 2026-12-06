"""Plex and Jellyfin library rescan helpers."""

from __future__ import annotations

import logging
import threading
import time
import xml.etree.ElementTree as ET
from urllib.parse import urlparse

import httpx

log = logging.getLogger(__name__)


class MediaServerError(RuntimeError):
    pass


def _normalize_base(url: str, default_port: int | None = None) -> str:
    value = (url or "").strip()
    if not value:
        raise MediaServerError("Server URL is empty")
    if not value.lower().startswith(("http://", "https://")):
        value = "http://" + value
    parsed = urlparse(value)
    if not parsed.netloc:
        raise MediaServerError(f"Invalid server URL: {url}")
    scheme = parsed.scheme
    netloc = parsed.netloc
    if default_port and ":" not in netloc.rsplit("@", 1)[-1]:
        netloc = f"{netloc}:{default_port}"
    return f"{scheme}://{netloc}{parsed.path.rstrip('/')}"


def _client(verify: bool = False) -> httpx.Client:
    return httpx.Client(
        verify=bool(verify),
        timeout=httpx.Timeout(25.0, connect=10.0),
        follow_redirects=True,
    )


# ---------------------------------------------------------------------------
# Plex
# ---------------------------------------------------------------------------


def _parse_plex_sections(payload) -> list[dict]:
    sections: list[dict] = []
    if isinstance(payload, dict):
        container = payload.get("MediaContainer") or {}
        directories = container.get("Directory") or container.get("directory") or []
        if isinstance(directories, dict):
            directories = [directories]
        for item in directories:
            sections.append(
                {
                    "key": str(item.get("key") or item.get("id") or ""),
                    "title": item.get("title") or item.get("name") or "Library",
                    "type": item.get("type") or "",
                }
            )
        return sections
    # XML response
    try:
        root = ET.fromstring(payload)  # type: ignore[arg-type]
    except (ET.ParseError, TypeError):
        return []
    for directory in root.findall(".//Directory"):
        sections.append(
            {
                "key": directory.attrib.get("key", ""),
                "title": directory.attrib.get("title", "Library"),
                "type": directory.attrib.get("type", ""),
            }
        )
    return sections


def plex_test(url: str, token: str, verify: bool = False) -> dict:
    base = _normalize_base(url, default_port=32400)
    if not token:
        raise MediaServerError("Plex token is required")
    headers = {"Accept": "application/json", "User-Agent": "yt-dlp-ez-manager"}
    try:
        with _client(verify) as client:
            response = client.get(
                f"{base}/library/sections",
                params={"X-Plex-Token": token},
                headers=headers,
            )
    except httpx.HTTPError as exc:
        raise MediaServerError(f"Could not connect to Plex at {base}: {exc}") from exc
    if response.status_code >= 400:
        raise MediaServerError(
            f"Plex returned HTTP {response.status_code}: {response.text[:200]}"
        )
    try:
        payload = response.json()
        container = payload.get("MediaContainer") or {}
        name = container.get("friendlyName")
        version = container.get("version")
    except ValueError:
        payload = response.text
        name = None
        version = None
        try:
            root = ET.fromstring(response.text)
            name = root.attrib.get("friendlyName")
            version = root.attrib.get("version")
        except ET.ParseError:
            name = None
    sections = _parse_plex_sections(payload)
    return {
        "ok": True,
        "server": name or "Plex",
        "version": version,
        "sections": sections,
    }


def plex_list_episodes(
    url: str,
    token: str,
    section_key: str,
    verify: bool = False,
) -> list[dict]:
    """Return all episode metadata for a Plex library section."""
    base = _normalize_base(url, default_port=32400)
    if not token:
        raise MediaServerError("Plex token is required")
    results: list[dict] = []
    start = 0
    page_size = 1000
    total: int | None = None
    try:
        with _client(verify) as client:
            while True:
                response = client.get(
                    f"{base}/library/sections/{section_key}/all",
                    params={
                        "type": "4",
                        "X-Plex-Token": token,
                        "X-Plex-Container-Start": str(start),
                        "X-Plex-Container-Size": str(page_size),
                    },
                    headers={"Accept": "application/json"},
                )
                if response.status_code >= 400:
                    raise MediaServerError(
                        f"Plex library query failed (HTTP {response.status_code}): "
                        f"{response.text[:200]}"
                    )
                container = (response.json() or {}).get("MediaContainer") or {}
                batch = container.get("Metadata") or []
                if isinstance(batch, dict):
                    batch = [batch]
                total = container.get("totalSize", total)
                for item in batch:
                    media = (item.get("Media") or [{}])[0]
                    part = (media.get("Part") or [{}])[0]
                    results.append(
                        {
                            "ratingKey": str(item.get("ratingKey") or ""),
                            "title": item.get("title") or "",
                            "show": item.get("grandparentTitle") or "",
                            "season": item.get("parentIndex"),
                            "episode": item.get("index"),
                            "file": part.get("file") or "",
                            "addedAt": item.get("addedAt"),
                        }
                    )
                start += len(batch)
                if not batch or (total is not None and start >= total) or start > 50000:
                    break
    except httpx.HTTPError as exc:
        raise MediaServerError(f"Could not connect to Plex at {base}: {exc}") from exc
    return results


def plex_section_count(
    url: str, token: str, section_key: str, verify: bool = False
) -> int | None:
    base = _normalize_base(url, default_port=32400)
    try:
        with _client(verify) as client:
            response = client.get(
                f"{base}/library/sections/{section_key}/all",
                params={
                    "type": "4",
                    "X-Plex-Token": token,
                    "X-Plex-Container-Start": "0",
                    "X-Plex-Container-Size": "1",
                },
                headers={"Accept": "application/json"},
            )
            response.raise_for_status()
            return (response.json() or {}).get("MediaContainer", {}).get("totalSize")
    except (httpx.HTTPError, ValueError):
        return None


def plex_set_episode_title(
    url: str,
    token: str,
    rating_key: str,
    title: str,
    verify: bool = False,
) -> dict:
    base = _normalize_base(url, default_port=32400)
    if not token:
        raise MediaServerError("Plex token is required")
    title = (title or "").strip()
    if not title:
        raise MediaServerError("Title cannot be empty")
    try:
        with _client(verify) as client:
            response = client.put(
                f"{base}/library/metadata/{rating_key}",
                params={
                    "X-Plex-Token": token,
                    "title.value": title,
                    "title.locked": "1",
                },
                headers={"Accept": "application/json"},
            )
    except httpx.HTTPError as exc:
        raise MediaServerError(f"Could not connect to Plex at {base}: {exc}") from exc
    if response.status_code >= 400:
        raise MediaServerError(
            f"Plex could not update item {rating_key} (HTTP {response.status_code}): "
            f"{response.text[:200]}"
        )
    return {"ok": True, "status": response.status_code}


def plex_scan(
    url: str,
    token: str,
    section_keys: list[str] | None = None,
    verify: bool = False,
) -> dict:
    info = plex_test(url, token, verify=verify)
    base = _normalize_base(url, default_port=32400)
    keys = [str(key) for key in (section_keys or []) if str(key)]
    if not keys:
        keys = [
            section["key"]
            for section in info["sections"]
            if section.get("type") in ("show", "movie", "artist")
        ]
    if not keys:
        raise MediaServerError("No Plex video libraries were found")

    results = []
    try:
        with _client(verify) as client:
            for key in keys:
                try:
                    response = client.get(
                        f"{base}/library/sections/{key}/refresh",
                        params={"X-Plex-Token": token},
                    )
                    results.append(
                        {
                            "section": key,
                            "ok": response.status_code < 400,
                            "status": response.status_code,
                        }
                    )
                except httpx.HTTPError as exc:
                    results.append({"section": key, "ok": False, "error": str(exc)})
    except httpx.HTTPError as exc:
        raise MediaServerError(f"Could not connect to Plex at {base}: {exc}") from exc
    return {"ok": any(r.get("ok") for r in results), "results": results}


# ---------------------------------------------------------------------------
# Jellyfin / Emby
# ---------------------------------------------------------------------------


def _jellyfin_headers(api_key: str) -> dict:
    return {
        "Accept": "application/json",
        "X-Emby-Token": api_key,
        "Authorization": f'MediaBrowser Token="{api_key}"',
        "User-Agent": "yt-dlp-ez-manager",
    }


def jellyfin_test(url: str, api_key: str, verify: bool = False) -> dict:
    base = _normalize_base(url, default_port=8096)
    if not api_key:
        raise MediaServerError("Jellyfin API key is required")
    try:
        with _client(verify) as client:
            info_response = client.get(
                f"{base}/System/Info", headers=_jellyfin_headers(api_key)
            )
            if info_response.status_code >= 400:
                raise MediaServerError(
                    f"Jellyfin returned HTTP {info_response.status_code}: "
                    f"{info_response.text[:200]}"
                )
            info = info_response.json()
            libraries: list[dict] = []
            try:
                folders = client.get(
                    f"{base}/Library/MediaFolders", headers=_jellyfin_headers(api_key)
                )
                if folders.status_code < 400:
                    for item in (folders.json().get("Items") or []):
                        libraries.append(
                            {
                                "key": item.get("Id"),
                                "title": item.get("Name") or "Library",
                                "type": item.get("CollectionType") or "",
                            }
                        )
            except (httpx.HTTPError, ValueError):
                pass
    except httpx.HTTPError as exc:
        raise MediaServerError(f"Could not connect to Jellyfin at {base}: {exc}") from exc
    return {
        "ok": True,
        "server": info.get("ServerName") or "Jellyfin",
        "version": info.get("Version"),
        "sections": libraries,
    }


def jellyfin_list_episodes(
    url: str,
    api_key: str,
    library_id: str,
    verify: bool = False,
) -> list[dict]:
    """Return all episode/video metadata for a Jellyfin library."""
    base = _normalize_base(url, default_port=8096)
    if not api_key:
        raise MediaServerError("Jellyfin API key is required")
    results: list[dict] = []
    start = 0
    page_size = 1000
    total: int | None = None
    try:
        with _client(verify) as client:
            while True:
                response = client.get(
                    f"{base}/Items",
                    params={
                        "ParentId": library_id,
                        "Recursive": "true",
                        "IncludeItemTypes": "Episode,Movie,Video",
                        "Fields": (
                            "Path,Name,DateCreated,SeriesName,"
                            "ParentIndexNumber,IndexNumber,Type"
                        ),
                        "SortBy": "DateCreated",
                        "SortOrder": "Descending",
                        "StartIndex": str(start),
                        "Limit": str(page_size),
                    },
                    headers=_jellyfin_headers(api_key),
                )
                if response.status_code >= 400:
                    raise MediaServerError(
                        f"Jellyfin library query failed (HTTP {response.status_code}): "
                        f"{response.text[:200]}"
                    )
                payload = response.json() or {}
                batch = payload.get("Items") or []
                total = payload.get("TotalRecordCount", total)
                for item in batch:
                    results.append(
                        {
                            "Id": str(item.get("Id") or ""),
                            "Name": item.get("Name") or "",
                            "Path": item.get("Path") or "",
                            "SeriesName": item.get("SeriesName") or "",
                            "ParentIndexNumber": item.get("ParentIndexNumber"),
                            "IndexNumber": item.get("IndexNumber"),
                            "DateCreated": item.get("DateCreated"),
                            "Type": item.get("Type"),
                        }
                    )
                start += len(batch)
                if not batch or (total is not None and start >= total) or start > 50000:
                    break
    except httpx.HTTPError as exc:
        raise MediaServerError(f"Could not connect to Jellyfin at {base}: {exc}") from exc
    return results


def jellyfin_section_count(
    url: str, api_key: str, library_id: str, verify: bool = False
) -> int | None:
    base = _normalize_base(url, default_port=8096)
    try:
        with _client(verify) as client:
            response = client.get(
                f"{base}/Items",
                params={
                    "ParentId": library_id,
                    "Recursive": "true",
                    "IncludeItemTypes": "Episode,Movie,Video",
                    "Limit": "1",
                },
                headers=_jellyfin_headers(api_key),
            )
            response.raise_for_status()
            return (response.json() or {}).get("TotalRecordCount")
    except (httpx.HTTPError, ValueError):
        return None


_JELLYFIN_ADMIN_CACHE: dict[str, tuple[float, str]] = {}
_JELLYFIN_ADMIN_LOCK = threading.Lock()


def _jellyfin_admin_user_id(
    client: httpx.Client, base: str, api_key: str
) -> str | None:
    cache_key = base + "|" + api_key[:8]
    now = time.time()
    with _JELLYFIN_ADMIN_LOCK:
        cached = _JELLYFIN_ADMIN_CACHE.get(cache_key)
        if cached and now - cached[0] < 600:
            return cached[1]
    try:
        response = client.get(f"{base}/Users", headers=_jellyfin_headers(api_key))
        response.raise_for_status()
        users = response.json() or []
    except (httpx.HTTPError, ValueError):
        return None
    admin = next(
        (
            user
            for user in users
            if (user.get("Policy") or {}).get("IsAdministrator")
        ),
        users[0] if users else None,
    )
    if not admin or not admin.get("Id"):
        return None
    user_id = str(admin["Id"])
    with _JELLYFIN_ADMIN_LOCK:
        _JELLYFIN_ADMIN_CACHE[cache_key] = (now, user_id)
    return user_id


def jellyfin_set_item_name(
    url: str,
    api_key: str,
    item_id: str,
    title: str,
    verify: bool = False,
) -> dict:
    """Update a Jellyfin item's Name and lock it against metadata refreshes."""
    base = _normalize_base(url, default_port=8096)
    if not api_key:
        raise MediaServerError("Jellyfin API key is required")
    title = (title or "").strip()
    if not title:
        raise MediaServerError("Title cannot be empty")
    try:
        with _client(verify) as client:
            user_id = _jellyfin_admin_user_id(client, base, api_key)
            params = {"userId": user_id} if user_id else None
            response = client.get(
                f"{base}/Items/{item_id}",
                params=params,
                headers=_jellyfin_headers(api_key),
            )
            if response.status_code >= 400:
                raise MediaServerError(
                    f"Jellyfin could not read item {item_id} "
                    f"(HTTP {response.status_code}): {response.text[:200]}"
                )
            item = response.json() or {}
            item["Name"] = title
            locked = list(item.get("LockedFields") or [])
            if "Name" not in locked:
                locked.append("Name")
            item["LockedFields"] = locked
            update = client.post(
                f"{base}/Items/{item_id}",
                params=params,
                json=item,
                headers=_jellyfin_headers(api_key),
            )
    except httpx.HTTPError as exc:
        raise MediaServerError(f"Could not connect to Jellyfin at {base}: {exc}") from exc
    if update.status_code >= 400:
        raise MediaServerError(
            f"Jellyfin could not update item {item_id} "
            f"(HTTP {update.status_code}): {update.text[:200]}"
        )
    return {"ok": True, "status": update.status_code}


def jellyfin_scan(
    url: str,
    api_key: str,
    library_ids: list[str] | None = None,
    verify: bool = False,
) -> dict:
    base = _normalize_base(url, default_port=8096)
    if not api_key:
        raise MediaServerError("Jellyfin API key is required")
    library_ids = [str(item) for item in (library_ids or []) if str(item)]
    try:
        with _client(verify) as client:
            if not library_ids:
                response = client.post(
                    f"{base}/Library/Refresh", headers=_jellyfin_headers(api_key)
                )
                if response.status_code >= 400:
                    raise MediaServerError(
                        f"Jellyfin refresh failed (HTTP {response.status_code}): "
                        f"{response.text[:200]}"
                    )
                return {
                    "ok": True,
                    "mode": "all",
                    "status": response.status_code,
                }

            results = []
            for item_id in library_ids:
                try:
                    response = client.post(
                        f"{base}/Items/{item_id}/Refresh",
                        params={
                            "Recursive": "true",
                            "MetadataRefreshMode": "Default",
                            "ImageRefreshMode": "Default",
                            "ReplaceAllMetadata": "false",
                            "ReplaceAllImages": "false",
                        },
                        headers=_jellyfin_headers(api_key),
                    )
                    results.append(
                        {
                            "library": item_id,
                            "ok": response.status_code < 400,
                            "status": response.status_code,
                        }
                    )
                except httpx.HTTPError as exc:
                    results.append(
                        {"library": item_id, "ok": False, "error": str(exc)}
                    )
            return {
                "ok": any(result.get("ok") for result in results),
                "mode": "selected",
                "results": results,
            }
    except httpx.HTTPError as exc:
        raise MediaServerError(f"Could not connect to Jellyfin at {base}: {exc}") from exc
