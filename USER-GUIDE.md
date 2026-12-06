# YourTube Manager

A small, self-hosted web manager for YouTube downloads built around **yt-dlp**. It is
designed to be a friendlier replacement for a folder full of shell scripts:

- search YouTube for **channels** and **videos**
- **browse a channel's videos** and download individual videos
- **sign in to YouTube** (cookie-based) and **import your subscriptions**
- add channels with **one click**
- download a video with **one click**
- schedule **automatic checks for new uploads** per channel
- flexible **file naming templates** (default matches the existing Plex-style scheme)
- **automatic yt-dlp updates** (daily check + manual "update now")
- **Plex / Jellyfin library rescans** after downloads
- user-configurable **download directory**, including NAS/SMB storage
- download archive migration so you don't re-download your existing library

> This is intended for personal media you are allowed to download. Respect YouTube's
> terms and the rights of content owners.

---

## Complete setup guide

### What you need

- A computer or server that stays on while downloads run.
- Docker Desktop on Windows or macOS, or Docker Engine on Linux.
- A folder where YouTube videos should be saved.
- About 2 GB of free disk space for the app and database, plus space for media.

### Step 1: Install Docker

#### Windows

1. Download Docker Desktop from <https://www.docker.com/products/docker-desktop/>.
2. Run the installer and accept the defaults.
3. Start Docker Desktop.
4. Wait until Docker Desktop says it is running.
5. Open **PowerShell** from the Start menu.

#### macOS

1. Download Docker Desktop from <https://www.docker.com/products/docker-desktop/>.
2. Open the downloaded `.dmg` file.
3. Drag Docker to Applications.
4. Open Docker from Applications.
5. Wait until Docker says it is running.
6. Open **Terminal**.

#### Linux (Ubuntu or Debian)

```bash
sudo apt update
```

```bash
sudo apt install -y curl
```

```bash
curl -fsSL https://get.docker.com -o get-docker.sh
```

```bash
sudo sh get-docker.sh
```

```bash
rm get-docker.sh
```

```bash
sudo systemctl enable --now docker
```

```bash
sudo usermod -aG docker "$USER"
```

Log out and log back in after the last command.

Confirm Docker is available:

```bash
docker --version
```

```bash
docker compose version
```

### Step 2: Download YourTube Manager

Repository:

```text
https://github.com/Heroin-Bob/YourTube-Manager
```

#### Linux or macOS with curl

```bash
cd ~/Downloads
```

```bash
curl -L -o yourtube-manager.tar.gz https://github.com/Heroin-Bob/YourTube-Manager/archive/refs/heads/main.tar.gz
```

```bash
tar -xzf yourtube-manager.tar.gz
```

```bash
cd YourTube-Manager-main
```

#### Windows with PowerShell

```powershell
cd $HOME\Downloads
```

```powershell
curl.exe -L -o yourtube-manager.zip https://github.com/Heroin-Bob/YourTube-Manager/archive/refs/heads/main.zip
```

```powershell
Expand-Archive -Path yourtube-manager.zip -DestinationPath .
```

```powershell
cd YourTube-Manager-main
```

#### Download the ZIP from GitHub

On GitHub, click **Code** and choose **Download ZIP**. Extract it, then open a terminal in
that folder.

#### Clone with git

```bash
git clone https://github.com/Heroin-Bob/YourTube-Manager.git
```

```bash
cd YourTube-Manager
```

Confirm you are in the project folder:

```bash
ls
```

On Windows PowerShell, use:

```powershell
dir
```

You should see `docker-compose.yml`, `Dockerfile`, `env.example`, and this guide.

### Step 3: Create your settings file

Copy the visible example file:

#### Windows PowerShell

```powershell
Copy-Item env.example .env
```

#### macOS or Linux

```bash
cp env.example .env
```

The hidden `.env.example` file has the same content.

Open `.env` in a text editor and start with:

```dotenv
PUID=1000
PGID=1000
TZ=Etc/UTC
WEB_PORT=8080
AUTH_PASSWORD=change-this-password
MEDIA_PATH=./downloads
```

- `PUID` and `PGID` control which user owns downloaded files.
- `TZ` sets the timezone for schedules.
- `WEB_PORT` is the browser port.
- `AUTH_PASSWORD` protects the web page. Change it.
- `MEDIA_PATH` is the host folder where videos are saved.

For a first test, use:

```dotenv
MEDIA_PATH=./downloads
```

To use a different folder, create it first and use its full path.

Linux or macOS example:

```dotenv
MEDIA_PATH=/home/yourname/YouTube
```

Windows example:

```dotenv
MEDIA_PATH=D:/YouTube
```

Use forward slashes in `.env`, even on Windows.

### Step 4: Find your user and group ID on Linux or macOS

Run:

```bash
id -u
```

```bash
id -g
```

Put the first number into `PUID` and the second number into `PGID` in `.env`.

On Windows, leave both at `1000`.

### Step 5: Start the container

Make sure Docker Desktop or the Docker service is running.

```bash
docker compose up -d --build
```

The first build can take several minutes.

Check the container:

```bash
docker compose ps
```

View live logs:

```bash
docker compose logs -f
```

Press `Ctrl+C` to stop viewing logs. This does not stop the container.

### Step 6: Open the web page

Open:

```text
http://localhost:8080
```

If you changed `WEB_PORT`, use the new port.

From another device on a trusted private network, use the server IP:

```text
http://192.168.1.50:8080
```

YourTube Manager is meant for local or trusted private-network use. Do not forward this port
on your router or expose it to the internet. For remote access, use a VPN rather than opening
the port.

When asked for authentication, the username can be anything. Use the password from
`AUTH_PASSWORD`.

### If Jellyfin or Plex is also running in Docker

If the media server and YourTube Manager run in separate containers, attach YourTube
Manager to the media server's Docker network and use the container name as the address.

Find the container names:

```bash
docker ps --format '{{.Names}}'
```

Find the Jellyfin network:

```bash
docker inspect jellyfin --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{"\n"}}{{end}}'
```

Find the Plex network if Plex is also in Docker:

```bash
docker inspect plex --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{"\n"}}{{end}}'
```

Create `docker-compose.override.yml` next to `docker-compose.yml`.

For Jellyfin only:

```yaml
services:
  yourtube-manager:
    networks:
      - default
      - jellyfin
networks:
  jellyfin:
    external: true
    name: jellyfin_default
```

For Jellyfin and Plex together:

```yaml
services:
  yourtube-manager:
    networks:
      - default
      - jellyfin
      - plex
networks:
  jellyfin:
    external: true
    name: jellyfin_default
  plex:
    external: true
    name: plex_default
```

Replace `jellyfin_default` or `plex_default` if `docker inspect` shows a different network
name.

Apply the change:

```bash
docker compose up -d --force-recreate
```

Use these internal addresses in Settings → Media Servers:

- Jellyfin: `http://jellyfin:8096`
- Plex: `http://plex:32400`

Test from the YourTube Manager container:

```bash
docker exec yourtube-manager curl -fsS http://jellyfin:8096/System/Info/Public
```

```bash
docker exec yourtube-manager curl -fsS -o /dev/null -w "%{http_code}\n" http://plex:32400/identity
```

If the media server uses host networking, use the host IP and port instead.

If the media server uses HTTPS with a self-signed certificate, disable **Verify HTTPS
certificates** in the media settings.

### Step 7: Complete the first-run wizard

The wizard opens automatically on the first visit. It guides you through:

- Plex
- Jellyfin
- Existing yt-dlp archive
- Channel list
- Thumbnails
- SponsorBlock
- YouTube cookies and subscriptions

To reopen the wizard later:

```text
http://localhost:8080/first-time-set-up-wizard?force=1
```

### Step 8: Add channels and start downloading

Open **Discover** to search YouTube, or open **Subscriptions** to manage channels.

Use **Add channel** to follow a creator. Use the **Dashboard** quick download box for
one-off videos.

### Common Docker commands

Stop the app:

```bash
docker compose stop
```

Start it again:

```bash
docker compose start
```

Restart it:

```bash
docker compose restart
```

View logs:

```bash
docker compose logs -f
```

Update after downloading a newer version:

```bash
docker compose up -d --build
```

Remove the container and network but keep settings and downloads:

```bash
docker compose down
```

---

## Using your NAS / SMB share

For example, a NAS media library might live at:

```
smb://192.168.1.50/Media/YouTube
```

There are two supported ways to let the container write there. **Option A is recommended**
because it is easier to manage and survives container changes.

### Option A — mount the share on the Docker host (recommended)

Install CIFS support on the host if needed:

```bash
sudo apt install cifs-utils
```

Mount the share:

```bash
sudo mkdir -p /mnt/youtube
sudo mount -t cifs "//192.168.1.50/Media/YouTube" /mnt/youtube \
  -o username=youruser,password=YOUR_PASSWORD,uid=1000,gid=1000,vers=3.0,iocharset=utf8
```

Then set in `.env`:

```dotenv
MEDIA_PATH=/mnt/youtube
```

Restart:

```bash
docker compose up -d
```

Inside the app set **Settings → Storage → Download directory** to `/downloads`
(the container path, not the host path).

To make it permanent, create `/etc/cifs-youtube`:

```
username=youruser
password=YOUR_PASSWORD
```

and add to `/etc/fstab`:

```
//192.168.1.50/Media/YouTube /mnt/youtube cifs credentials=/etc/cifs-youtube,uid=1000,gid=1000,vers=3.0,nofail 0 0
```

> Replace the example share path, IP address and username with your own.

### Option B — Docker-managed CIFS volume

This lets Compose mount the share directly, with no host mount. Use the included
`docker-compose.smb.yml`.

Fill in `.env`:

```dotenv
SMB_DEVICE=//192.168.1.50/Media/YouTube
SMB_HOST=192.168.1.50
SMB_USER=youruser
SMB_PASSWORD=YOUR_PASSWORD
SMB_VERSION=3.0
PUID=1000
PGID=1000
MEDIA_PATH=unused
```

Then:

```bash
docker compose -f docker-compose.smb.yml up -d --build
```

The app's download directory stays `/downloads`.

If you change the SMB credentials or share later, Docker keeps the old mount
options on the volume. Recreate it:

```bash
docker compose -f docker-compose.smb.yml down
docker volume rm yourtube-manager_youtube_media
docker compose -f docker-compose.smb.yml up -d
```

**Credentials note:** keep `.env` private. It is already in `.gitignore`; do not commit it.

---

## First-run checklist

On the first visit, YourTube Manager opens the **first-run setup wizard** at
`/first-time-set-up-wizard`. It guides you through media servers, archive import,
channel import, thumbnails, SponsorBlock and optional YouTube cookies/subscriptions.
You can revisit the wizard later at:

```
http://SERVER-IP:PORT/first-time-set-up-wizard?force=1
```

The checklist below is a quick reference for those same settings.

1. **Import your archive** — Settings → Import → *Import download archive*.
   Paste the contents of your existing `archive.txt`. This prevents
   re-downloading videos you already have.
2. **Import your channels** — Settings → Import or Subscriptions → *Import channels*.
   Paste your existing `channels.txt` (or add channels from Discover).
3. **Optional: sign in to YouTube** — Settings → Cookies. Upload or paste a
   Netscape-format `cookies.txt` exported from a logged-in browser. This unlocks
   **Import subscriptions** and age-restricted videos.
4. **Check storage** — Settings → Storage → *Test*. Confirm the path is writable
   and has free space.
5. **Set your naming scheme** — Settings → Naming. The default reproduces the
   `Channel/Year/Channel - SYYYYEMMDD - Title.mp4` layout.
6. **Configure media servers** — Settings → Media servers (optional).

---

## Naming scheme

Templates use standard **yt-dlp output template** syntax and are relative to the
download directory.

Default (matches the existing manual workflow):

```
%(channel)s/%(upload_date>%Y)s/%(channel)s - S%(upload_date>%Y)sE%(upload_date>%m)02s%(upload_date>%d)02s - %(title).200s.%(ext)s
```

Common examples:

| Template | Result |
| --- | --- |
| `%(channel)s/%(title).200s.%(ext)s` | `Channel/Video Title.mp4` |
| `%(channel)s/%(upload_date>%Y)s/%(channel)s - %(title).200s.%(ext)s` | `Channel/2026/Channel - Title.mp4` |
| `%(upload_date>%Y-%m-%d)s - %(title).200s.%(ext)s` | `2026-01-15 - Title.mp4` |
| `%(title).200s [%(id)s].%(ext)s` | `Title [dQw4w9WgXcQ].mp4` |

Each channel can also have its **own template override** in the channel edit dialog.

Useful tokens: `%(channel)s`, `%(title)s`, `%(upload_date>%Y)s`, `%(id)s`, `%(ext)s`,
`%(upload_date)s`. Live preview is shown in Settings → Naming.

---

## Schedules and new-video detection

Each channel has:

- **Auto-download** on/off
- **Schedule mode**: interval, cron, or manual
- **Interval** in minutes (e.g. 360 = every 6 hours)
- **Cron** expression for advanced schedules (5-field cron, container local time)
- **Max videos per check** (newest N uploads inspected)
- **Naming template override**

A background tick checks due channels. For each one it lists the newest N uploads,
skips anything already in the yt-dlp archive or the manager database, and queues
individual downloads. Downloads appear with live progress and can be cancelled.

### Initial backlog when adding a channel

When you add a channel, choose how much of its existing catalog to import:

- **Last N videos** (default **10**) — queues the newest N unarchived uploads.
- **From a date to now** — walks the channel newest-first and queues uploads on or
  after the chosen date. It stops once it reaches older videos.
- **Entire channel** — enumerates the whole channel and queues every unarchived
  video. This can queue a very large number of downloads.

The initial import runs in the background and shows progress on the channel card.
It does not block the page, and it starts even if auto-download is disabled.
Future scheduled checks are unaffected and still use **Max videos per check**.

Tips:

- `Max videos per check = 10` is a good default. Increase it for very active channels.
- Use **Check all** after importing many channels.
- The archive is the source of truth for "already downloaded", so importing your
  existing archive first is important.
- Turning on auto-download for a channel queues its newest N uploads that aren't
  already in the archive. The first check can therefore fetch a little recent
  backlog; `Max videos per check` controls how far back it looks.

---

## Downloads

- **Dashboard** — quick one-click URL box, active queue, and a YouTube cookie
  status card showing whether cookies are loaded, contain login cookies, are
  expired, or need refreshing.
- **Discover → Channels** — each result has a **Videos** button that opens a
  dedicated channel browser. Browse videos with **Newest first**, **Most popular**
  or **Least popular** sorting, load more pages, and download individual videos.
  Popularity sorting is computed from up to the newest 2,000 videos for very
  large channels.
- **Discover → Videos** — search and download, including a "Download again"
  option for videos already in your library.
- **Dashboard → Add download** — paste multiple URLs, one per line.
- **Downloads** — filters, live progress, speed/ETA, logs, retry, cancel, copy path.
  Completed items show the saved file name. Failures show a short reason such as
  members-only, age-restricted, unavailable or lost network connection; the full
  yt-dlp output remains available in the job log.
  **Retry failed** re-queues failed downloads in place (the failed row becomes
  queued/downloading again, so a video never shows twice); members-only failures
  are skipped automatically.
- **SponsorBlock** — optionally remove community-marked sponsored segments and
  other categories from downloaded videos (Settings → Downloading).
- **Media Servers** — a dedicated tab showing Plex/Jellyfin health, library
  counts, selected libraries and scan status, plus a **YouTube title cleanup**
  tool that can fix generic/filename-based episode titles.
- **Library** — browse downloaded videos in a YouTube-style grid, play them in
  the browser, search and sort by recently added, title, channel or upload date,
  drill into a channel, then rename or delete videos and thumbnails.
- **Archive** — search, sort, drill into creators, bulk-redownload, or remove
  entries from the yt-dlp archive. A persistent SQLite index caches metadata so
  the archive is only scanned in bulk once.
- Files are only ever written to the configured download directory.
  Deleting a job from history never deletes media files.

Downloads run as separate `yt-dlp` processes. Concurrency, rate limit, retries,
sleep intervals, thumbnail writing, metadata embedding, and format selection are
all configurable in Settings → Downloading.

### Library

The **Library** tab scans the entire configured download directory, not just
videos recorded by this app. That includes files downloaded before the manager
was installed or by other tools.

- The filesystem index is cached in SQLite. The initial scan runs the first time
  the Library is used. After that, browsing uses the cached index and completed
  app downloads are added immediately without rescanning the folder. Press
  **Reload/Rescan** to pick up files added or changed by external tools.
- Plex optimized copies under `Plex Versions` directories are skipped so the
  library does not show duplicate copies of the same video.
- When a file matches a known video ID, its YouTube title, channel, upload date,
  duration and archive metadata are used. Other files get their channel from the
  top-level folder and their title/date from the naming pattern.
- **Videos** tab — YouTube-style cards with local thumbnails, channel, upload
  date, file size and video ID.
  Sort by newest/oldest upload, title or channel. **Missing IDs / info** filters
  the view to videos that still need identification or metadata.
- **Channels** tab — creator cards with video counts and library size. Open a
  channel to see its videos and sort them by newest/oldest upload, title or
  channel.
- **Select videos** with the dot on each thumbnail or by clicking anywhere on a
  card. Selecting one or more shows an **Actions** dropdown with
  **Re-download selected**, **Delete selected** and **Clear selection**.
- **Play** — stream the video directly in the browser from disk.
- **Thumbnails** — use an external `.jpg`/`.webp`/`.png` sidecar when present.
  If there is no sidecar, the thumbnail embedded in the media file is extracted
  and cached automatically. Remote YouTube thumbnails are only a fallback if no
  local or embedded image exists. Downloads with embedded thumbnails no longer
  write a separate thumbnail file.
- **Runtime** — read directly from the local media file with `ffprobe`, not from
  YouTube. This is stored separately from YouTube metadata and therefore reflects
  SponsorBlock trimming or any other edit made to the file. Existing library
  runtimes are filled in automatically in the background; new downloads are
  probed immediately after completion.
- **Rename** — change the display title and/or the file name. Thumbnail sidecars
  are renamed to match by default. Paths are validated against the download
  directory, and any known library/archive indexes are updated.
- **Delete** — removes the media file and its local thumbnail. If the file has a
  known video ID, you can optionally also remove it from the yt-dlp archive so it
  can be downloaded again.
- **Copy path** is available everywhere. **Re-download** and **Open on YouTube**
  appear when the file has a known video ID.
- **Identify video IDs** — run a scan for one video, the current channel, or the
  entire library. The scan includes videos with a missing ID **and** videos whose
  ID exists but whose title or upload date has not been logged yet. Existing IDs
  are used directly to fetch metadata; otherwise the matcher searches YouTube
  using the folder channel name and filename title. Unmatched files show a small
  **ID not found** indicator and can be fixed manually with an ID or URL.
  Scans run in the background with pause/resume/stop and progress reporting.
- **Identify manually** — the identify window has a YouTube search box, a manual
  ID/URL field, and a **No ID** option. **No ID** keeps the filename-derived title
  and upload date, records the local runtime and removes the video from the
  missing-ID list.
- **Remove a wrong ID** — open **Rename** on a video with an ID and use
  **Remove ID association**. The title, channel and upload date are rebuilt from
  the filename/folder structure.
- **Video info log** — every matched or downloaded video stores its YouTube ID,
  title and upload date in a dedicated SQLite log (`/api/video-log`). Successful
  downloads add an entry automatically. Use **Identify IDs** to find missing IDs
  for existing library videos; successful matches are queued for the background
  metadata update workflow to fill in their details and thumbnails.

Deleting or renaming files does not trigger an immediate Plex/Jellyfin scan; the
media servers pick up the change on their next scheduled scan.

### Archive

The **Archive** tab imports the yt-dlp download archive into a persistent SQLite
index. The archive file remains the source of truth; the index only caches
metadata so you can search and sort without rescanning everything each time.

- **Search** by title, creator or video ID.
- **Sort** by upload date, creator, title or when the entry was first seen.
- **Filter by creator** and drill into that creator's videos.
- **Redownload selected** or **Redownload all** for a creator (forces a fresh
  download and overwrites existing media).
- **Remove selected** or **Remove all from a creator** from the archive.
  Removing an archive entry never deletes the downloaded media file.
- A backup of the archive file is created as `archive.txt.bak` whenever entries
  are removed.

Archive entries need metadata (title, creator, upload date) for sorting. The
first time you open the tab, click **Build metadata index**. It fetches metadata
once in the background, caches it in SQLite, and can be paused/resumed. New
downloads made by the app update the index automatically. New entries added by
external tools appear as pending and can be indexed by running the build again.

### SponsorBlock

Settings → Downloading includes a **SponsorBlock** section. Enable
**Remove SponsorBlock segments** and choose the segment categories you want cut
out. The default is **Sponsor**, which covers paid promotions and sponsored
segments. Other categories include self-promotion, interaction reminders, intros,
outros, previews, non-music sections, filler, and highlights.

The removal is performed by yt-dlp with ffmpeg after the download finishes, so the
saved file is already trimmed. Segment data is fetched from the community
SponsorBlock database (`sponsor.ink`). If a video has no matching segments, it is
left unchanged.

---

## yt-dlp updates

The container ships the official standalone `yt-dlp_linux` binary. It can update
itself in place without rebuilding the image.

- **Daily check** at the time configured in Settings → Automation.
- **Manual check** and **Update now** on the dashboard and Settings → System.
- The latest GitHub release is compared to the installed version.
- If self-update is unavailable, the app downloads the latest release binary and
  atomically replaces it.

The app shows the current version in the sidebar so you can see when an update landed.

---

## Plex and Jellyfin rescans

After a successful download the manager can trigger a library scan. Scans are
debounced (default 20 seconds) so a batch of downloads results in one scan.

### Plex

1. Open Plex Web → any item → **Get Info** → **View XML**.
2. Copy the `X-Plex-Token=...` value from the URL.
3. In the manager: Settings → Media servers → enter the server URL
   (e.g. `http://192.168.0.10:32400`) and token → **Test & load libraries**.
4. Select the YouTube library/libraries to refresh. If none are selected, all
   video libraries are refreshed.

### Jellyfin

1. Jellyfin Dashboard → **API Keys** → create a key.
2. In the manager: Settings → Media servers → enter the URL
   (e.g. `http://192.168.0.10:8096`) and API key → **Test & load libraries**.
3. Check the libraries to refresh (for example **YouTube**). If none are
   selected, a full `Library/Refresh` is performed.
4. Enable **Trigger Jellyfin rescans**.

If Jellyfin or Plex also run in Docker, see **If Jellyfin or Plex is also running in Docker**
in the complete setup guide at the top of this document.

You can also trigger a rescan manually at any time from the media settings,
the Media Servers tab, or dashboard.

### YouTube title cleanup

Open **Media Servers → YouTube Naming**. The manager reads the selected YouTube
library and flags episodes whose titles are not useful, such as:

- Plex fallback titles like `Episode 1121`
- Jellyfin titles that are still the full filename, e.g.
  `LS Mark - S2026E1102 - Trying to Understand the Friday the 13th`

For each item it suggests the real video title by parsing the configured naming
scheme and, where available, the manager's download history. You can:

- edit any suggested title before applying it
- select individual items with checkboxes
- select all items on the page
- apply the selected titles directly to the Plex or Jellyfin database

Plex episode titles are locked after the update so metadata refreshes do not
overwrite them. Jellyfin's `Name` field is likewise locked. The tool never applies
changes automatically — you always review and approve them first.

---

## Signing in to YouTube, subscriptions and age verification

### Why cookies instead of a password form?

Google does not provide a password/OAuth login flow that download tools like
yt-dlp can use for YouTube. The supported method is a **Netscape cookies.txt**
exported from a browser where you are already signed in. This app never receives
your Google password, and the sign-in panel walks you through the process.

### Sign in

1. Sign in normally at [youtube.com](https://www.youtube.com) in your browser.
2. Export the `youtube.com` cookies in Netscape format (with subdomains). A
   browser extension such as **Get cookies.txt LOCALLY** works well.
3. In the manager, open **Settings → Cookies**.
4. Upload the file or paste its contents, then click **Save & verify**.

**Important:** the export must include **HttpOnly cookies**. YouTube's login
cookies (`SID`, `SAPISID`, etc.) are HttpOnly, and an export that omits them will
load but won't be signed in. In cookie-export extensions, enable the option to
include HttpOnly cookies. Browser exports that use the `#HttpOnly_` prefix are
supported.

YouTube also **rotates login cookies** as a security measure. If you continue
using the same browser session after exporting, the exported cookies can be
invalidated. The most reliable method is:

1. Open a **private/incognito window** and sign in to YouTube.
2. Export the cookies immediately.
3. Upload them here, then close the private window without using it further.

If the app says the cookies were rotated or expired, repeat those steps. This is
why a stored cookie file that worked previously can suddenly stop working.

The panel shows whether the cookies are valid, how many subscriptions YouTube
returned, and whether cookies are enabled for downloads. Open **Cookie
diagnostics** on that page to see the login cookie names that were found. Cookies
are stored in `/config/cookies.txt`.

If you already use yt-dlp locally, you can often generate the file from your
browser profile instead:

```bash
yt-dlp --cookies-from-browser firefox --cookies cookies.txt \
  --skip-download https://www.youtube.com
```

(Use `chrome`, `chromium`, `edge`, etc. and close the browser if the profile is
locked.)

### Import subscriptions

After a successful sign-in:

1. Open **Subscriptions → From subscriptions** (or the button in Settings → Cookies).
2. Pick the channels to add.
3. **Auto-download is off by default.** Toggle it per channel while importing,
   or use the "auto all" switch. You can change it later with the switch on each
   channel card.
4. Click **Add selected**.

Auto-download schedules for imported channels are staggered slightly so adding a
large subscription list doesn't hammer YouTube all at once.

### Age-restricted videos

The same cookies are passed to yt-dlp for **searches, metadata, and downloads**, so
videos that require an age-verified account can be downloaded normally. Keep yt-dlp
updated if a video still fails, and make sure **Use these cookies for downloads…**
is enabled on the Cookies settings page.

### Security

A cookies.txt file grants access to your YouTube session. Treat it like a password,
keep `/config` private, and re-export/upload it if YouTube invalidates the session.
The app never logs or returns cookie values through its API.

---

## Security

YourTube Manager is intended to run locally or on a trusted private network. It controls
downloads and can read download paths, cookies, and media-server tokens, so it should not be
exposed to the wider network or the public internet.

- Run it on the same machine or a trusted private LAN.
- Do not publish or forward the web port, default `8080`, to the internet or an untrusted network.
- Do not treat `AUTH_PASSWORD` as a substitute for network isolation. It is an extra layer.
- If remote access is necessary, use a VPN such as WireGuard or Tailscale instead of opening a port.
- Tokens and cookies are stored in `/config`; protect that directory.

To bind the web UI to the machine running Docker only, change the port mapping in
`docker-compose.yml`.

Instead of:

```yaml
ports:
  - "${WEB_PORT:-8080}:8080"
```

Use:

```yaml
ports:
  - "127.0.0.1:${WEB_PORT:-8080}:8080"
```

Then recreate the container:

```bash
docker compose up -d --force-recreate
```

---

## Backup and updates

Create a complete in-app backup from **Settings → System → Import/Export Database
Backup**. The exported zip contains the database, settings, subscriptions,
Plex/Jellyfin credentials, cookies, download archive and library metadata. Media
files are not included.

You can also back up the `config/` folder (or the `/config` volume):
`manager.db`, `archive.txt`, `cookies.txt`.

To update the app itself:

```bash
docker compose up -d --build
```

The download archive and database live in `config/`, so rebuilding the container
is safe.

---

## Troubleshooting

**Permission denied / files owned by the wrong user**
Set `PUID` and `PGID` in `.env` to match your host user (`id -u`, `id -g`).
For CIFS, the mount's `uid`/`gid` must also match.

**SMB mount fails**
Verify the full share path and version. For example, a working device path
is `//192.168.1.50/Media/YouTube` with `vers=3.0`. Test from the host with
`smbclient` before involving Docker.

**Downloads fail with 403 / bot check**
Upload cookies and click **Update now** for yt-dlp. Some videos are region-,
age-, or membership-restricted and may still fail.

**“Requested format is not available” / “Only images are available” / “n challenge solving failed”**
YouTube requires a JavaScript runtime to solve its download challenges. The
Docker image includes **Deno** for this. If you run the app outside Docker,
install Deno >= 2.3 or Node >= 22 and ensure it is on `PATH` (`deno --version`).
Then click **Downloads → Retry failed**.

**“Join this channel to get access to members-only content”**
This is not a technical failure. The video requires a paid channel membership;
the cookies must come from an account that has that membership. The “Retry
failed” action skips these automatically.

**“YouTube did not return any subscription channels”**
1. Open **Settings → Cookies → Cookie diagnostics**. If *Login cookies found* is
   `none`, the export omitted HttpOnly cookies. Re-export with HttpOnly included.
2. If login cookies are present but signed-in checks fail, the session was
   invalidated by YouTube. Sign in again in the browser and export fresh cookies.
3. Make sure the cookies are for `youtube.com` / `.youtube.com` and belong to the
   account that has the subscriptions.

**Media scan does not run**
Confirm URL/token/API key with **Test & load libraries**, ensure
`Trigger Jellyfin rescans` is on for Jellyfin, and check the last scan time on the
dashboard. Plex may take a moment to show new files.

**Update says permission denied**
The container user must own `/opt/yt-dlp`. The provided image and entrypoint handle
this; if you customized the image, make that directory writable by `PUID`.

---

## Development

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

CONFIG_DIR=./config \
DOWNLOAD_DIR=./downloads \
YTDLP_PATH=./ytdlp/yt-dlp \
uvicorn app.main:app --host 0.0.0.0 --port 8080
```

`YTDLP_PATH` can point at any yt-dlp binary during development.

### Project layout

```
app/
  main.py            FastAPI routes and app lifecycle
  db.py              SQLite schema and helpers
  downloader.py      Queue, yt-dlp process management, progress parsing
  scheduler.py       Channel schedules, daily updates, media scan debounce
  youtube.py         Channel search, resolution, video/channel listing
  media_servers.py   Plex and Jellyfin API clients
  updater.py         Version checks and self-update
  static/            Web UI (no build step)
Dockerfile
docker-compose.yml
docker-compose.smb.yml
entrypoint.sh
```
