#!/bin/sh
set -eu

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

if [ "$(id -u)" = "0" ]; then
    # Align the runtime user with the host's PUID/PGID so downloads land with
    # the right ownership on bind mounts.
    if [ "$(id -g app)" != "$PGID" ]; then
        groupmod -o -g "$PGID" app >/dev/null 2>&1 || true
    fi
    if [ "$(id -u app)" != "$PUID" ]; then
        usermod -o -u "$PUID" app >/dev/null 2>&1 || true
    fi

    mkdir -p "$CONFIG_DIR"
    chown -R "$PUID:$PGID" "$CONFIG_DIR" >/dev/null 2>&1 || true

    # A freshly-created bind mount can be root-owned. Only adjust the top-level
    # directory, and ignore failures on network/read-only filesystems.
    if [ -d /downloads ]; then
        chown "$PUID:$PGID" /downloads >/dev/null 2>&1 || true
    fi

    # Make sure the standalone updater can replace its own binary.
    chown "$PUID:$PGID" "$(dirname "${YTDLP_PATH:-/opt/yt-dlp/yt-dlp}")" >/dev/null 2>&1 || true

    exec gosu "$PUID:$PGID" "$@"
fi

exec "$@"
