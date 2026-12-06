FROM python:3.12-slim

ARG TARGETARCH
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    CONFIG_DIR=/config \
    DOWNLOAD_DIR=/downloads \
    YTDLP_PATH=/opt/yt-dlp/yt-dlp \
    TZ=Etc/UTC

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        ffmpeg \
        gosu \
        tzdata \
    && rm -rf /var/lib/apt/lists/*

# Official standalone yt-dlp build. Keeping it outside the Python environment
# lets `yt-dlp -U` update itself in place at runtime.
RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
        amd64) asset="yt-dlp_linux" ;; \
        arm64) asset="yt-dlp_linux_aarch64" ;; \
        arm) asset="yt-dlp_linux_armv7l" ;; \
        *) echo "Unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    mkdir -p /opt/yt-dlp; \
    curl -fsSL --retry 5 \
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}" \
        -o /opt/yt-dlp/yt-dlp; \
    chmod 0755 /opt/yt-dlp/yt-dlp; \
    /opt/yt-dlp/yt-dlp --version

# yt-dlp needs a supported JavaScript runtime to solve YouTube's n challenge.
# Deno is the recommended runtime and is enabled automatically when on PATH.
RUN set -eux; \
    deno_arch=""; \
    case "${TARGETARCH:-amd64}" in \
        amd64) deno_arch="x86_64-unknown-linux-gnu" ;; \
        arm64) deno_arch="aarch64-unknown-linux-gnu" ;; \
        *) echo "WARNING: Deno is not available for ${TARGETARCH}; YouTube formats may be limited" ;; \
    esac; \
    if [ -n "${deno_arch}" ]; then \
        curl -fsSL --retry 5 \
            "https://github.com/denoland/deno/releases/latest/download/deno-${deno_arch}.zip" \
            -o /tmp/deno.zip; \
        python3 -c "import zipfile; zipfile.ZipFile('/tmp/deno.zip').extract('deno', '/usr/local/bin')"; \
        chmod 0755 /usr/local/bin/deno; \
        rm -f /tmp/deno.zip; \
        deno --version; \
    fi

RUN groupadd -g 1000 app \
    && useradd -u 1000 -g app -m -s /bin/bash app \
    && mkdir -p /config /downloads \
    && chown -R app:app /config /downloads /opt/yt-dlp

WORKDIR /app
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY app /app/app
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh

VOLUME ["/config", "/downloads"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--no-access-log"]
