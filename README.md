# YourTube Manager

YourTube Manager is a self-hosted web app for downloading YouTube channels and videos with
yt-dlp. It can monitor channels, download new uploads, keep an archive so videos are not
downloaded twice, import your YouTube subscriptions, and trigger Plex or Jellyfin library
rescans.

This README is written for someone who has never used Docker before. Follow the steps in
order.

For the full feature documentation, see [USER-GUIDE.md](USER-GUIDE.md).

---

## What you need

- A computer or server that stays on while downloads run.
- Docker Desktop on Windows or macOS, or Docker Engine on Linux.
- A folder where your downloaded YouTube videos should be stored.
- About 2 GB of free disk space for the app and its database, plus space for your media.

---

## Step 1: Install Docker

### Windows

1. Download Docker Desktop from <https://www.docker.com/products/docker-desktop/>.
2. Run the installer and accept the defaults.
3. Start Docker Desktop after installation.
4. Wait until Docker Desktop says it is running.
5. Open **PowerShell** from the Start menu.

### macOS

1. Download Docker Desktop from <https://www.docker.com/products/docker-desktop/>.
2. Open the downloaded `.dmg` file.
3. Drag Docker to Applications.
4. Open Docker from Applications.
5. Wait until Docker says it is running.
6. Open **Terminal**.

### Linux (Ubuntu or Debian)

Open a terminal and run these commands one at a time.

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

After the last command, log out and log back in so the Docker permission change takes effect.

Confirm Docker works:

```bash
docker --version
```

```bash
docker compose version
```

---

## Step 2: Download this project

Repository:

```text
https://github.com/Heroin-Bob/YourTube-Manager
```

You can download the project in whichever way is easiest for you. `curl` is already included
on Windows 10 and Windows 11, macOS, and most Linux systems.

### Option A: Download with curl on Linux or macOS

Open Terminal and run:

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

Confirm you are in the project folder:

```bash
ls
```

### Option B: Download with curl on Windows

Open PowerShell and run:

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

Confirm you are in the project folder:

```powershell
dir
```

### Option C: Download the ZIP from GitHub

On GitHub, click the green **Code** button and choose **Download ZIP**.

Extract the ZIP to a folder you can easily find.

Examples:

- Windows: `C:\Users\YourName\Downloads\YourTube-Manager-main`
- macOS: `/Users/YourName/Downloads/YourTube-Manager-main`
- Linux: `/home/yourname/Downloads/YourTube-Manager-main`

Open a terminal in that folder.

#### Windows

Open the folder in File Explorer, hold **Shift**, right-click inside the folder, and choose
**Open PowerShell window here**.

#### macOS or Linux

Open Terminal and change into the folder:

```bash
cd /path/to/YourTube-Manager-main
```

Replace `/path/to/YourTube-Manager-main` with the real folder path.

Confirm you are in the right place:

```bash
ls
```

### Option D: Clone with git

If you already use git:

```bash
git clone https://github.com/Heroin-Bob/YourTube-Manager.git
```

```bash
cd YourTube-Manager
```

You should now see files including `docker-compose.yml`, `Dockerfile`, and `README.md`.

---

## Step 3: Create your settings file

The project includes a file called `env.example`. Copy it to a new file called `.env`. The hidden `.env.example` file is the same content if your file manager shows hidden files.

### Windows PowerShell

```powershell
Copy-Item env.example .env
```

### macOS or Linux

```bash
cp env.example .env
```

Now open `.env` in a text editor such as Notepad, TextEdit, or VS Code.

Start with these values:

```dotenv
PUID=1000
PGID=1000
TZ=Etc/UTC
WEB_PORT=8080
AUTH_PASSWORD=change-this-password
MEDIA_PATH=./downloads
```

### What each setting means

- `PUID` and `PGID` control which user owns downloaded files.
- `TZ` sets the timezone used by schedules.
- `WEB_PORT` is the port you open in your browser.
- `AUTH_PASSWORD` protects the web page. Change it to your own password.
- `MEDIA_PATH` is the folder on your computer or server where videos are saved.

For a first test, `MEDIA_PATH=./downloads` is the easiest choice. Docker creates the folder
inside the project.

To use a different folder, create the folder first and then use its full path.

Examples:

```dotenv
MEDIA_PATH=D:/YouTube
```

```dotenv
MEDIA_PATH=/Users/YourName/YouTube
```

```dotenv
MEDIA_PATH=/home/yourname/YouTube
```

Use forward slashes in `.env`, even on Windows.

Save the `.env` file.

---

## Step 4: Find your user and group ID on Linux or macOS

On Windows, you can normally leave `PUID=1000` and `PGID=1000`.

On Linux or macOS, run these commands in the project folder:

```bash
id -u
```

```bash
id -g
```

Put the first number into `PUID` and the second number into `PGID` in `.env`.

Example:

```dotenv
PUID=1000
PGID=1000
```

---

## Step 5: Start the app

Make sure Docker Desktop is running, or the Docker service is active on Linux.

Then run:

```bash
docker compose up -d --build
```

The first build can take several minutes because Docker downloads the base image, yt-dlp,
FFmpeg, and Deno.

Check that the container started:

```bash
docker compose ps
```

You should see a container named `yourtube-manager` with a status that includes `Up`.

View the logs:

```bash
docker compose logs -f
```

Press `Ctrl+C` to stop viewing logs. This does not stop the container.

---

## Step 6: Open the web page

Open a browser on the same computer:

```text
http://localhost:8080
```

If you changed `WEB_PORT`, use your new port instead.

To open it from another device on the same network, use the server's IP address:

```text
http://192.168.1.50:8080
```

Replace `192.168.1.50` with the IP address of the machine running Docker.

When the page asks for a username and password, the username can be anything. Use the
password you put in `AUTH_PASSWORD`.

---

## Step 7: Complete the first-run wizard

On the first visit, YourTube Manager opens the setup wizard automatically.

The wizard helps you configure:

- Plex
- Jellyfin
- An existing yt-dlp archive
- A channel list
- Thumbnails
- SponsorBlock
- YouTube cookies and subscriptions

Every step is optional. You can change the settings later.

If you need to open the wizard again later, use:

```text
http://localhost:8080/first-time-set-up-wizard?force=1
```

The force option opens the wizard without erasing your saved data.

---

## Step 8: Add channels and start downloading

After the wizard, open **Discover** to search YouTube, or open **Subscriptions** to see the
channels you imported or added.

Use **Add channel** to follow a channel. New uploads can download automatically according to
the schedule you choose.

Use the **Dashboard** quick download box for one-off video URLs.

---

## Common commands

Stop the app without deleting anything:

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

Update the app after downloading a newer version of the project:

```bash
docker compose up -d --build
```

Remove the container and network but keep your settings and downloads:

```bash
docker compose down
```

Do not delete the `config` folder or your media folder unless you intend to lose your
settings or downloads.

---

## Back up your data

The easiest way to back up everything is inside the app:

1. Open **Settings**.
2. Open **System**.
3. Find **Import/Export Database Backup**.
4. Click **Export backup**.
5. Save the `.zip` file somewhere safe.

The backup includes settings, subscriptions, Plex and Jellyfin credentials, cookies, the
download archive, and library metadata. It does not include your downloaded video files.

To restore it later, use **Import backup** in the same section.

You can also copy the whole `config` folder to another location. It contains the database,
cookies, archive, and library thumbnails.

---

## Troubleshooting

### `docker: command not found`

Docker is not installed, or your terminal was opened before installation finished. Install
Docker, then close and reopen the terminal.

### `Cannot connect to the Docker daemon`

Docker is not running. Start Docker Desktop on Windows or macOS. On Linux run:

```bash
sudo systemctl start docker
```

### `port is already allocated`

Another program is using port `8080`. Open `.env`, change `WEB_PORT=8080` to another port
such as `8081`, then run:

```bash
docker compose up -d
```

Open the new port in your browser.

### The first-run page says the download folder is not ready

Check that `MEDIA_PATH` in `.env` points to a real folder. For a first test, use:

```dotenv
MEDIA_PATH=./downloads
```

Then run:

```bash
docker compose up -d --force-recreate
```

### Permission denied when writing downloads

On Linux, make sure `PUID` and `PGID` match your normal user:

```bash
id -u
```

```bash
id -g
```

Update `.env`, then restart:

```bash
docker compose up -d --force-recreate
```

### I cannot open it from another computer

Use the IP address of the Docker machine, not `localhost`, and make sure both devices are on
the same network.

```text
http://192.168.1.50:8080
```

Also check that your firewall allows the port.

### I forgot the web password

Open `.env`, change `AUTH_PASSWORD`, save the file, and restart:

```bash
docker compose up -d --force-recreate
```

---

## Security notes

- Change the default `AUTH_PASSWORD`.
- Do not expose this app directly to the public internet without HTTPS and a reverse proxy.
- Keep the `.env` file private.
- Keep the `config` folder private because it contains cookies and media server tokens.
- Only download content you have permission to download.

---

## Still stuck?

Check the container logs first:

```bash
docker compose logs --tail 100
```

For advanced configuration, including SMB/NAS shares and media server setup, see
[USER-GUIDE.md](USER-GUIDE.md).
