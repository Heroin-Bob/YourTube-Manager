# YourTube Manager

YourTube Manager is a self-hosted web app for managing YouTube downloads with yt-dlp. It
gives you a clean browser interface for subscribing to channels, downloading individual
videos, tracking your archive, and keeping Plex or Jellyfin libraries up to date.

It is designed for personal media you are allowed to download. Respect YouTube's terms and
the rights of content owners.

> **Local use only:** YourTube Manager is intended for use on the same machine or a trusted
> private network. Do not publish, forward, or open its web port to the internet or an
> untrusted network.

## Features

- Search YouTube for channels and videos
- Browse a channel's uploads and download individual videos
- Subscribe to channels and automatically detect new uploads
- Import your existing yt-dlp archive and channel lists
- Import YouTube subscriptions using a signed-in cookies file
- Schedule automatic channel checks
- Flexible file naming templates
- Automatic yt-dlp updates
- Optional SponsorBlock segment removal
- Trigger Plex and Jellyfin library rescans after downloads
- Custom download directories, including NAS/SMB storage
- Full configuration backup and restore

## Start here

**Complete setup instructions are in the User Guide:**

[Open the YourTube Manager User Guide →](USER-GUIDE.md)

GitHub link:

```text
https://github.com/Heroin-Bob/YourTube-Manager/blob/main/USER-GUIDE.md
```

The User Guide covers:

- Installing Docker
- Downloading YourTube Manager
- Creating the `.env` settings file
- Starting the container
- First-run setup
- Connecting to Jellyfin and Plex running in Docker
- Backup and restore
- Common Docker commands
- Troubleshooting

## Security

- Run YourTube Manager locally or on a trusted private LAN.
- Do not expose or forward its web port, default `8080`, to the internet or an untrusted network.
- Use `AUTH_PASSWORD` as an extra layer, not as a replacement for network isolation.
- If you need remote access, use a VPN such as WireGuard or Tailscale instead of opening the port.
- Keep the `.env` file and the `config` folder private.
