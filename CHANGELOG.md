# Changelog

## Unreleased

One app ([addendum 2](docs/blueprint-addendum-2-one-app.md)), phases A to D: one runtime with no Redis, a built-in download client, plugins installed from the browser, installers and release builds for Windows, macOS and Linux, and an update check.

### Update check
- Admins see when a newer HiveLive is out, with a link to its release, and Settings → Updates shows this version and the latest. It asks GitHub at most once a day while an admin uses HiveLive, sends nothing about your server, and can be turned off (`UPDATE_CHECK=false` turns it off for good). Nothing installs itself.

### Linux and macOS installers, and release builds
- `pnpm package --installer` also builds a Linux `.deb` (HiveLive in `/opt/hivelive`, the `hivelive` command, an apps-menu entry, and a systemd user service for starting at login) and, on a Mac, a `.dmg` with HiveLive.app (starts at login through a LaunchAgent).
- A release workflow builds and smoke-tests every package on Windows, Linux (x64, ARM64) and macOS (Apple silicon, Intel), and drafts a GitHub release for a version tag.
- FFmpeg for packages is pinned and checksum-verified (`scripts/fetch-ffmpeg.mjs`); on macOS it's built from pinned sources.

### Windows installer
- `pnpm package --installer` builds a Windows installer (Inno Setup 6): per user with no admin prompt, Start menu shortcuts to open and stop HiveLive, and (on by default) starting it in the background at sign-in. Updating stops the running copy first; uninstalling keeps your data.
- `--background` starts HiveLive with no window, logging to `logs/hivelive.log` in the data folder, and `--stop` shuts a running one down cleanly.

### Portable build
- `pnpm package` builds a folder that runs HiveLive with nothing else installed: its own Node, the app, the web app and (with `--ffmpeg`) FFmpeg. The launcher opens HiveLive in the browser. Data goes in the usual per-user folder for the OS, with settings in `settings.env` there.
- The portable build is about 385 MB on Windows (it was 928 MB): HiveLive's code is compiled to JavaScript, only what the app loads is kept, and a shared FFmpeg build is recommended.
- HiveLive applies database migrations to a Postgres server itself, recorded the way `prisma migrate deploy` records them, so the Prisma CLI is no longer needed to run HiveLive (it's only used in development).
- `media/`, `downloads/`, `cache/` and `plugins/` now default to inside `DATA_DIR` (they were relative to the repo or the working folder). Nothing changes for a checkout (`DATA_DIR` is `./data`) or Docker (which sets them).

### Plugins
- **Install from file** in Settings → Plugins: upload a plugin's `.zip` to install it, or a newer one to update it. **Remove** deletes one (not while an indexer uses it). Copying a folder into the plugins folder still works.
- Uploads are checked before anything is written: plain paths only, code, manifest and docs files only, and size limits. An update that reaches different hosts is switched off until an admin turns it on again.

### Downloads
- **Built-in download client:** HiveLive downloads and seeds torrents itself, so qBittorrent and Transmission are now optional. It's used whenever no other client is chosen, so downloads work on a fresh install. Settings → Download client sets its folder and speed limits.
- Downloads carry on after a restart without downloading or checking files again.
- **Add to library** while streaming keeps the same torrent (and what's already fetched) instead of downloading it again.
- `.torrent` links that redirect to a magnet link (common with Jackett and Prowlarr) work.
- `TORRENT_PORT` sets the port for incoming peers, for streaming and downloads. `PREVIEW_TORRENT_PORT` still works.
- The built-in client isn't available when the API and worker run as separate processes (`--role`); use qBittorrent or Transmission there.

### Running it
- HiveLive is one process: the API, the worker and the web app (`apps/server`). `pnpm dev`, `pnpm start` and the Docker image all run it. `--role api` / `--role worker` still split it across two processes on one Postgres server.
- **Redis is gone.** Sessions, caches, rate limits and live events are kept in the database, and background jobs too (the queue lite mode already used). Events between separate processes go through Postgres notifications.
- The standard Docker setup is two containers, HiveLive and Postgres (was web, API, worker, Postgres and Redis), from the same image as lite mode. HiveLive serves the web app itself, with the same security headers Caddy sent.
- Without `DATABASE_URL`, HiveLive uses PGlite in the data folder (lite mode); `pnpm lite` forces it. Migrations are applied on start either way.

### Upgrading
- **Everyone signs in again once:** sessions were in Redis (or `sessions.json` in lite mode), and now live in the database.
- **Docker (standard setup):** pull, then `docker compose -f docker/docker-compose.yml up -d --build --remove-orphans` to replace the old containers. Your Postgres data and `HIVELIVE_MASTER_KEY` carry over; the `redisdata` volume is no longer used and can be deleted (`docker volume rm hivelive_redisdata`). Jobs that were waiting in Redis are dropped; downloads, the library and settings aren't affected, and the regular checks run again on start.
- HiveLive now listens on `HIVELIVE_PORT` directly (no Caddy in front). Behind your own reverse proxy, set `TRUST_PROXY=true` in `docker/.env`. If you had edited `docker/Caddyfile` for HTTPS, put Caddy (or another proxy) in front instead.
- **From source:** `REDIS_URL` and `LITE_DATABASE_URL` are no longer read; delete them from `.env` if you like. `pnpm db:down` and `docker compose ... --remove-orphans` remove the old Redis container.

## 0.1.0 (2026-11-28)

First release: roadmap phases 1 to 6 of [`docs/blueprint.md`](docs/blueprint.md). An early version, so expect rough edges.

### Search and downloads
- Your own indexers: Jackett, Prowlarr, generic Torznab, or indexer plugins. HiveLive ships with none.
- Optional P2P index: publish titles and torrent ids from your library, or search an index another HiveLive you trust is running. Off until an admin turns it on. No video files are stored there.
- One search across all of them, with filters for quality, seeders and size.
- qBittorrent or Transmission as the download client, with live progress.
- Finished downloads are organized into the library automatically, with hardlinks where possible.

### Library and metadata
- Posters, descriptions, genres, ratings, cast and episode names from TMDB and AniList.
- Automatic matching, with a Fix match picker for the ones it gets wrong.
- Discover page: trending rows, Continue Watching, and recommendations ("Because you watched…", genre rows).
- Follow shows to get new-episode notifications in the app or by webhook.

### Watching
- Browser playback of anything: direct play when the browser can, otherwise FFmpeg converts it, on the GPU when there is one (NVENC, Quick Sync, VA-API, VideoToolbox, AMF).
- Subtitles kept from downloads, extracted from MKV files, or fetched from OpenSubtitles, with a timing adjustment.
- Resume where you left off, watched marks, favorites, and Up next between episodes, all per person.
- Streaming while downloading: watch a search result from the swarm, then add it to the library. Off until an admin turns it on.

### Running it
- Docker setup (web, API, worker, Postgres, Redis), or **lite mode**: one container with no database server or Redis, for NAS boxes and small machines.
- A guide for Synology, Unraid and TrueNAS SCALE.
- Runs on Windows, macOS and Linux, x64 and ARM.
- Plugins for indexers and notification channels, sandboxed.

### Hardening
- Security review: a permission test for every route, protection against cross-site requests and sockets, rate limits on costly routes, and a dependency audit in CI. See [`docs/security.md`](docs/security.md).
- Load tests for conversions running at once, and `pnpm bench:transcodes` to find what a machine can handle.
- End-to-end tests in a real browser, from first-run setup to playback.
- Accessibility (WCAG 2.2 AA): automated checks on every page, full keyboard use, and screen-reader support in the player.

### Not in this release
- Two-factor sign-in, adding members from the UI, and per-account sign-in lockout (see [`docs/security.md`](docs/security.md)).
