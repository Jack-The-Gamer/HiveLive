# Changelog

## Unreleased

## 0.2.4 (2026-11-29)

### Updates
- On Windows (installer) and portable builds, admins can click **Update and restart** in Settings → Updates. HiveLive downloads the new release, checks that its checksums were signed by HiveLive's release key, installs it and starts again. The page reloads on the new version. A portable update that doesn't start goes back to the old version. The macOS app, the Linux .deb and Docker show how to update instead.
- When a HiveLive using PGlite starts on a new version, it first copies its database to `DATA_DIR/backups/`, keeping the two newest copies.

### Releases
- The release workflow signs `SHA256SUMS` with the `RELEASE_SIGNING_KEY` secret (`node scripts/release-key.mjs generate` makes the key).

### Upgrading
- 0.2.3 and earlier can't update themselves: install 0.2.4 the usual way. From 0.2.4 on, Settings → Updates installs the next version.

## 0.2.3 (2026-11-29)

### Search
- A search for a film shows one entry, with each release listed under it. A show does the same, with seasons under the show and episodes under each season. Versions stay visible and sort by how many people are seeding and listing them. Resolution breaks a tie, and a low score never hides a release.

### Playback
- When an episode ends, the player lists the releases that can play the next one, best first. The first starts after 10 seconds unless you pick another, pause auto-play, or leave the player. Just before it starts, that one torrent is looked up on the DHT and skipped when nobody is there. A thin swarm does not outrank a copy in the library, and a torrent nobody claims to be seeding is left off the list. A size that cannot be the claimed picture sorts down. A file that didn't match its claim is remembered on this install and sorts last next time.

### Accounts
- An account locks for 15 minutes after five wrong passwords or codes. Settings → People is where an admin adds and removes members, and can unlock an account or turn off its two-factor. Each person can turn on two-factor in Settings → Account. With `TRUST_PROXY=true`, `AUTH_PROXY_HEADER` (Authelia's `Remote-User`, Authentik's `X-authentik-username`) signs that person in.

### Packaging
- An installed HiveLive on Windows keeps an icon in the tray: the same amber hexagon as the app. Open HiveLive shows it in the browser, and Stop HiveLive shuts it down.
- On Linux, `loginctl enable-linger` keeps that user's HiveLive running after they log out. The package prints the command; it does not turn linger on itself. There is still no machine-wide service.

### Download client
- The built-in client can stop seeding after a ratio or a number of hours, cap how many torrents download at once, and ask the router to forward its port. A title shared to the people's library keeps seeding. Progress comes from the client as it happens.

### P2P index
- Listings are signed with this install's key and the exchange is encrypted. A listing whose signature or metadata hash doesn't match is dropped. A seeder count is still how many installs say they are seeding, and how many still list it. This install keeps at most 8,000 listings and drops the ones last repeated longest ago. There is no reward for sharing.

### Upgrading
- Installs from 0.2.2 find each other on a different swarm and won't see these listings until they update. After updating, turn sharing on again under **Settings → P2P index** if it was on.

## 0.2.2 (2026-11-29)

### P2P index
- The P2P index is a people's library: opted-in HiveLives find each other on the public DHT and exchange titles and torrent ids directly. No account, and no central server. A peer can see this machine's address, as with any swarm, and not who you are.
- `P2P_INDEX_URL` and `P2P_INDEX_COORDINATOR` are gone. `P2P_INDEX_PORT` is the port other HiveLives connect to (a free port unless you set one).

### Upgrading
- A 0.2.1 index address is no longer used. Turn sharing on again under **Settings → P2P index**. Set `P2P_INDEX_PORT` only when you want a fixed port for other HiveLives to connect to.

## 0.2.1 (2026-11-29)

### P2P index
- The P2P index is one opt-in index for every HiveLive, not a private network of servers that share a key. Share the whole library or selected titles; search includes what every other opted-in install has published. Titles and torrent ids only, never the video files.
- Settings no longer has a network key, "Accept other HiveLive servers", or a coordinator URL. Every install uses `P2P_INDEX_URL`. `P2P_INDEX_COORDINATOR=true` is the one install that stores the index.

### Upgrading
- A 0.2.0 P2P setup (network key, coordinator URL, or accepting other servers) is not kept. Turn sharing on again under **Settings → P2P index**.

## 0.2.0 (2026-11-29)

One app ([addendum 2](docs/blueprint-addendum-2-one-app.md)): run an installer, add your indexers, and go. One runtime with no Redis, a built-in download client, plugins installed from the browser, installers and release builds for Windows, macOS and Linux, an update check, and a first-run flow. Also: binding torrent traffic to a VPN connection with a kill switch ([addendum 3](docs/blueprint-addendum-3-vpn.md)), and the opt-in P2P index ([addendum 1](docs/blueprint-addendum-1-p2p-index.md)).

The installers aren't code-signed yet: Windows SmartScreen and macOS Gatekeeper will ask before they run.

### First run
- Right after the admin account, three short steps, then Search: the **library folder**, your **indexers** (Torznab, Prowlarr, Jackett or an installed plugin), and the **TMDB key** (with what's missing without it). Each can be skipped, and all of it is in Settings later. Installs set up before this don't see it.
- The library folder can now be chosen in the browser, with a **folder browser** for the server's drives and folders (admin-only), and changed later in **Settings → Library folder**. Changing it doesn't move anything: new files go to the new folder, and files already in the library keep playing.
- If the library is on another drive than the downloads, the built-in client's downloads move to `HiveLive Downloads` next to it, so finished files are hardlinked instead of copied.
- `MEDIA_ROOT`, when set, fixes the library folder (the Docker images set it to `/data/media`); first run then just shows it.

### VPNs
- **Settings → Network connection for torrents** keeps downloads, seeding and streaming on one network connection, such as your VPN's, like qBittorrent's "network interface" setting. Metadata, subtitles, artwork and indexers stay on the normal connection.
- **Kill switch:** if that connection goes down or changes address, every torrent stops (progress saved, shown as paused, not failed) until it's back, and Downloads tells everyone why. Nothing falls back to the normal connection.
- Status shows what this machine knows: the connection, its address, whether it's up, whether anything is paused, and the listening port. HiveLive never asks an outside service for your address.
- While a connection is chosen, uTP, WebRTC peers and local peer discovery are off. IPv4 only. In Docker, put the container behind a VPN container instead.
- The torrent engine now runs in a process of its own (it restarts itself if it crashes).

### P2P index
- Optional P2P index: publish titles and torrent ids from your library, or search an index another HiveLive you trust is running. Off until an admin turns it on. No video files are stored there.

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

### Fixes
- Stopping a stream on Windows could leave its conversion folder in the cache: HiveLive now waits for FFmpeg to exit before deleting it.
- A download restarted from its saved .torrent file keeps the peers its magnet link named.

### Upgrading
- **Library folder:** if your `.env` (from source) sets `MEDIA_ROOT`, the library folder stays fixed there; delete the line to choose it in Settings instead. Docker is unchanged (fixed at `/data/media`).
- **Everyone signs in again once:** sessions were in Redis (or `sessions.json` in lite mode), and now live in the database.
- **Docker (standard setup):** pull, then `docker compose -f docker/docker-compose.yml up -d --build --remove-orphans` to replace the old containers. Your Postgres data and `HIVELIVE_MASTER_KEY` carry over; the `redisdata` volume is no longer used and can be deleted (`docker volume rm hivelive_redisdata`). Jobs that were waiting in Redis are dropped; downloads, the library and settings aren't affected, and the regular checks run again on start.
- HiveLive now listens on `HIVELIVE_PORT` directly (no Caddy in front). Behind your own reverse proxy, set `TRUST_PROXY=true` in `docker/.env`. If you had edited `docker/Caddyfile` for HTTPS, put Caddy (or another proxy) in front instead.
- **From source:** `REDIS_URL` and `LITE_DATABASE_URL` are no longer read; delete them from `.env` if you like. `pnpm db:down` and `docker compose ... --remove-orphans` remove the old Redis container.

## 0.1.0 (2026-11-28)

First release: roadmap phases 1 to 6 of [`docs/blueprint.md`](docs/blueprint.md). An early version, so expect rough edges.

### Search and downloads
- Your own indexers: Jackett, Prowlarr, generic Torznab, or indexer plugins. HiveLive ships with none.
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
- The P2P index from blueprint addendum 1.
- Two-factor sign-in, adding members from the UI, and per-account sign-in lockout (see [`docs/security.md`](docs/security.md)).
