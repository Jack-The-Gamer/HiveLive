# HiveLive

Self-hosted media manager: search your own indexers, stream, and keep a clean library with metadata.
Design docs live in [`docs/`](docs/) — start with [`docs/blueprint.md`](docs/blueprint.md).

**Version 0.2.4** ([changelog](CHANGELOG.md)): updates you install from inside the app (Windows installer and portable builds), checked against HiveLive's release signature. Free software under the [GNU AGPL v3](LICENSE).

**Status:**
- **Phase 1 is complete:**
  - foundations: login and first-run setup
  - indexer settings (Jackett, Prowlarr, generic Torznab) and unified search
  - qBittorrent (and, since Phase 5, Transmission) downloads with live progress
  - automatic organizing into the library
  - Library and title pages
  - browser playback with seeking
- **Phase 2 is complete:**
  - metadata (posters, backdrops, descriptions, genres, ratings, cast and episode names from TMDB/AniList)
  - automatic matching with a Fix match picker, and the image cache
  - the Discover page
  - subtitles (kept from downloads, searched and fetched from OpenSubtitles, with a timing adjustment in the player)
- **Phase 3 is complete:**
  - play anything, with FFmpeg converting what the browser can't play, audio track switching, and subtitles extracted from MKV files
  - streaming while downloading: watch a search result straight from the swarm, then **Add to library** (off until an admin turns it on)
- **Phase 4 is complete:**
  - resume where you left off, Continue Watching, watched marks, Up next between episodes, and favorites
  - following shows, with new-episode notifications in the app and by webhook
  - recommendations on Discover ("Because you watched…", genre rows)
- **Phase 5 is complete:**
  - Transmission as a second download client
  - plugins for indexers and notification channels
  - hardware-accelerated conversion
  - lite mode (one container, no database server)
  - a [NAS guide](docs/nas.md) for Synology, Unraid and TrueNAS SCALE
- **Phase 6 (hardening), done:**
  - done: dependency audit in CI, a route-by-route permission test, cross-site request and socket protection, rate limits on searches, downloads, conversions and subtitles. See [docs/security.md](docs/security.md).
  - done: load tests for conversions running at once, and `pnpm bench:transcodes` to find how many this machine can handle
  - done: end-to-end tests in a real browser (Playwright): first-run setup, settings, search, download, library, playback and resume
  - an accessibility pass: automated WCAG checks on every page, keyboard use throughout, and the player's controls (see [Accessibility](#accessibility))
- **P2P index** ([addendum 1](docs/blueprint-addendum-1-p2p-index.md)), optional and off by default. Settings → P2P index. See [P2P index](#p2p-index).
- **One app** ([addendum 2](docs/blueprint-addendum-2-one-app.md)), so Docker, qBittorrent and Jackett/Prowlarr become optional:
  - done: one process, no Redis (phase A)
  - done: a [built-in download client](#the-built-in-download-client), used unless you choose qBittorrent or Transmission (phase B)
  - done: installing and removing plugins from the browser (phase C)
  - started (phase D): a [portable build](#portable-build) with its own Node and FFmpeg, [installers](#installers) for Windows, Linux (.deb) and macOS (.dmg), and a [release workflow](#releases) that builds them all
  - done: [update checks](#updates) for admins (phase D is complete)
  - done: a [first-run flow](#first-run): library folder, indexers and TMDB right after the admin account (phase E)
- **In-app updates** ([addendum 4](docs/blueprint-addendum-4-in-app-updates.md)): the Windows installer and portable builds update from Settings → Updates, after checking the release's signature. See [Updates](#updates).

**Runs on** Windows, macOS and Linux (x64 and Apple Silicon/ARM), either with Docker (recommended for a home server or NAS) or from source. With Docker there are two setups:
- **Standard** (`docker/docker-compose.yml`): HiveLive and Postgres containers. Recommended when several people use it at once, or for big libraries.
- **[Lite mode](#lite-mode-one-container)** (`docker/docker-compose.lite.yml`): one container with no database server. For small NAS boxes and single-board computers, or to try HiveLive quickly.

Both use the same image: HiveLive is one process running the API, the background worker and the web app.

## Install with Docker (recommended)

You need Docker:
- **Windows and macOS:** Docker Desktop.
- **Linux:** Docker Engine with the Compose plugin.
- **NAS:** Synology Container Manager, Unraid or TrueNAS SCALE. See the **[NAS guide](docs/nas.md)** for folders, permissions (`PUID`/`PGID`), GPUs and backups on each.

The commands are the same in PowerShell, cmd, bash and zsh.

1. **Create `docker/.env` with fresh secrets.** Either of these works:
   - With Node.js installed:

     ```bash
     node scripts/setup-env.mjs --docker
     ```

   - Without Node.js: copy `docker/.env.example` to `docker/.env`. Set `POSTGRES_PASSWORD` to any long random string, and `HIVELIVE_MASTER_KEY` to the output of:

     ```bash
     docker run --rm node:22-bookworm-slim node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
     ```

2. **Edit `docker/.env`:**
   - `HIVELIVE_DATA` is the folder for your library. It holds `media/` (organized library) and `downloads/` (where downloads are saved). Examples: `D:/HiveLive` on Windows, `/Users/you/HiveLive` on macOS, `/volume1/hivelive` on Synology.
   - On Linux or a NAS, set `PUID`/`PGID` to the user that owns that folder (`id` shows them).
   - To use HiveLive from other devices, set `HIVELIVE_BIND=0.0.0.0`.

3. **Start it:**

   ```bash
   docker compose -f docker/docker-compose.yml up -d --build
   ```

4. **Open** http://localhost:8080 (or your `HIVELIVE_PORT`), create the admin account, and follow [first run](#first-run).

**What runs:**
- **`hivelive`:** the web app, the API and the background work (downloads, organizing, metadata and subtitles). It applies database migrations on start.
- **Downloads and streaming while downloading** run inside `hivelive`. It connects to peers on its own (outgoing only by default). To also accept incoming peers, which helps seeding, set `TORRENT_PORT` in `docker/.env` and uncomment the matching `ports` lines under `hivelive` in the compose file.
- **`postgres`:** internal only, never exposed. Sessions and background jobs are kept there too.

**Download client:** HiveLive downloads torrents itself, into `/data/downloads`, unless you choose qBittorrent or Transmission under **Settings → Download client** (see [the built-in download client](#the-built-in-download-client)). To use one of those:
- **qBittorrent in the same compose file:** uncomment the `qbittorrent` service in it, then use `http://qbittorrent:8080` and save path `/data/downloads`.
- **Elsewhere:** point it at the same `downloads/` folder, and add a path mapping in Settings if it reports different paths. For example, qBittorrent's `/downloads` is HiveLive's `/data/downloads`.
- **Transmission:** choose it under **Settings → Download client** and use its remote-access address (usually `http://host:9091`). Turn on remote access in its preferences (or `rpc-enabled` in `settings.json`); if HiveLive runs on another machine, allow it in `rpc-whitelist` or turn on a username and password. HiveLive's tags become Transmission labels, which need Transmission 3.0 or newer.

**Hardlinks:** keep `media/` and `downloads/` inside the one `HIVELIVE_DATA` folder. Hardlinks only work within a single mount, and otherwise every file gets copied.

**Hardware acceleration:** video conversion uses a GPU when one is passed to the `hivelive` container (see the commented lines under `hivelive` in the compose file); otherwise it uses the CPU.
- **Intel (Quick Sync via VA-API):** uncomment `devices: /dev/dri` and add the render group to `group_add`. Find its number with `stat -c %g /dev/dri/renderD128` on the host. Intel's driver is in the image.
- **AMD (VA-API):** the same, plus `EXTRA_PACKAGES=mesa-va-drivers` in `docker/.env`, then rebuild.
- **NVIDIA (NVENC):** install the NVIDIA Container Toolkit on the host and uncomment the `deploy` block. On Windows, Docker Desktop with WSL 2 passes NVIDIA GPUs through the same way.
- **Unraid / Synology:** pass `/dev/dri` (Intel/AMD) or the NVIDIA GPU to the container in the template, the same as for Plex or Jellyfin.
- **Checking it:** **Settings → Playback** shows which encoder is used, and why the others were skipped.

**HTTPS:** put HiveLive behind your reverse proxy (Caddy, nginx, Traefik...), then set `TRUST_PROXY=true` and `SESSION_COOKIE_SECURE=true` in `docker/.env`. To let Authelia or Authentik sign people in, also set `AUTH_PROXY_HEADER` (`Remote-User` or `X-authentik-username`) and make the proxy overwrite that header. For access from outside your home, prefer a VPN (WireGuard/Tailscale) over opening ports.

**Update:**

```bash
git pull
docker compose -f docker/docker-compose.yml up -d --build --remove-orphans
```

`--remove-orphans` clears out containers a newer version no longer uses. Before upgrading, check the [changelog](CHANGELOG.md) for steps.

**Back up:**
- the `hivelive_pgdata` volume, or a `pg_dump`
- `docker/.env`: `HIVELIVE_MASTER_KEY` decrypts your stored API keys and passwords
- your `HIVELIVE_DATA` folder

## Lite mode (one container)

The same HiveLive as the standard setup, without the Postgres container: the database is [PGlite](https://pglite.dev) (Postgres compiled to WebAssembly, stored as files in your data folder), so it's the same schema and features.

```bash
docker compose -f docker/docker-compose.lite.yml up -d --build
```

Then open http://localhost:8080 and create the admin account. On a NAS, see the [NAS guide](docs/nas.md) first.
- **Settings:** none are required. It reads `docker/.env` if there is one, with the same `HIVELIVE_DATA`, `PUID`/`PGID`, `HIVELIVE_BIND`, `HIVELIVE_PORT`, `HW_ACCEL` and `EXTRA_PACKAGES` as the standard setup. Download clients, hardlinks and hardware acceleration work the same way (the GPU lines are under the `hivelive` service).
- **The data folder** holds everything: `db/` (the database, including who's signed in), `media/`, `downloads/`, `cache/`, `plugins/`, and `master.key`.
- **`master.key`** is created on first start and decrypts your stored API keys and passwords. Back it up with the rest. To use your own key instead, set `HIVELIVE_MASTER_KEY`.
- **Back up** by copying the data folder while the container is stopped (`docker compose -f docker/docker-compose.lite.yml stop`). Copying `db/` while it runs can give a broken copy.
- **HTTPS:** put it behind your reverse proxy, then set `TRUST_PROXY=true` and `SESSION_COOKIE_SECURE=true` in `docker/.env`.

**Standard or lite?**
- **Lite** uses less memory and has one container to manage. Database queries share a CPU core with the rest of HiveLive, which suits a household.
- **Standard** suits several people browsing and streaming at once, and big libraries. With Postgres, the API and the background worker can also run as separate processes or on separate machines: start one with `--role api` and the other with `--role worker`, both with the same `DATABASE_URL` and `HIVELIVE_MASTER_KEY`.
- **Moving** from one to the other isn't automated yet: the databases are separate. Library files can be shared, so a library can be re-imported by organizing it again.

**From source:** `pnpm lite` builds the web app and starts HiveLive on http://localhost:3000 with PGlite in `data/db`, ignoring `DATABASE_URL` in `.env` so it never touches the development Postgres. `DATA_DIR` moves the data folder. `pnpm dev:lite` is the same with hot reload, with the web app on :5173. (`pnpm start` is the same as `pnpm lite`, but uses `DATABASE_URL` when it's set.)

## Run from source (development)

**Requirements:**
- Node.js 22 or newer
- pnpm 10 (`npm install -g pnpm`)
- Docker, for the development Postgres (optional: `pnpm dev:lite` and `pnpm test:lite` need none)
- FFmpeg 4.4 or newer (5+ recommended), for playing files the browser can't. Everything else works without it.
  - **Windows:** `winget install Gyan.FFmpeg`
  - **macOS:** `brew install ffmpeg`
  - **Linux:** `sudo apt install ffmpeg` (or your distribution's package)
  - If it isn't on your `PATH`, set `FFMPEG_PATH` and `FFPROBE_PATH` in `.env`. The Docker image includes it.

All the commands below work the same on Windows, macOS and Linux.

### First-time setup

```bash
pnpm install
```

```bash
pnpm env:init
```

```bash
pnpm db:up
```

```bash
pnpm db:migrate
```

`env:init` creates `.env` with random secrets, `db:up` starts Postgres in Docker, and `db:migrate` applies the database migrations (HiveLive also applies them itself on start).

### Daily development

```bash
pnpm dev
```

This runs HiveLive (API and worker, one process) on :3000 and the web app on http://localhost:5173. Run `pnpm db:up` first if the Docker containers aren't running. On a fresh database you'll see the first-run screen to create the admin account.

| Command | What it does |
|---|---|
| `pnpm typecheck` | Type-check every package |
| `pnpm test` | All tests (API/worker tests use a separate `hivelive_test` database) |
| `pnpm test:unit` | Package tests only; no Postgres needed |
| `pnpm test:integration` | API and worker tests against Postgres |
| `pnpm test:lite` | API and worker tests on PGlite in memory; needs no Docker |
| `pnpm lite` / `pnpm dev:lite` | Run on PGlite (see [Lite mode](#lite-mode-one-container)) |
| `pnpm start` | Build the web app and run HiveLive the way the Docker image does |
| `pnpm test:e2e` | End-to-end tests in a real browser (see [End-to-end tests](#end-to-end-tests)) |
| `pnpm test:vpn` | Binding torrents to a "VPN" connection and its kill switch, in Linux containers on two Docker networks; needs Docker |
| `pnpm test:linux` | All tests in a Linux container with FFmpeg, against the dev Postgres (needs `pnpm db:up`). Handy on Windows/macOS, or without a local FFmpeg; pass other pnpm args to run something else, e.g. `pnpm test:linux typecheck` |
| `pnpm bench:transcodes` | How many videos this machine can convert at once (see [How many conversions at once](#how-many-conversions-at-once)) |
| `pnpm db:migrate` | Create/apply a migration after editing `packages/db/prisma/schema.prisma` |
| `pnpm db:studio` | Browse the database in Prisma Studio |
| `pnpm db:down` | Stop the Docker containers (data is kept in volumes) |
| `pnpm docker:up` / `pnpm docker:down` | Start/stop the production Docker stack |
| `pnpm mock:indexer` | Fake Torznab indexer for trying Search without Jackett (see below) |
| `pnpm mock:qbittorrent` | Fake qBittorrent for trying Downloads without a real client (see below) |
| `pnpm mock:transmission` | Fake Transmission, the same but on port 9091 |
| `pnpm mock:metadata` | Fake TMDB + AniList + OpenSubtitles on port 8095 (see below) |
| `pnpm mock:seeder` | Shares local videos over BitTorrent, for trying Stream (see below) |
| `pnpm package` | A portable build for this OS and CPU (see [Portable build](#portable-build)) |

### Portable build

`pnpm package` builds a folder that runs HiveLive with nothing else installed (no Node, pnpm or Docker): `dist/hivelive-<version>-<os>-<arch>/`. It's the base the installers (addendum 2, phase D) will wrap.

```bash
pnpm package --ffmpeg C:/ffmpeg/bin
```

- **`--ffmpeg`:** the folder with `ffmpeg` and `ffprobe` to bundle (licence files beside it come too). `node scripts/fetch-ffmpeg.mjs` gets the pinned one for this machine and prints that folder (see [Releases](#releases)), so `pnpm package --ffmpeg "$(node scripts/fetch-ffmpeg.mjs)"` works anywhere. Prefer a GPL **shared** build, such as BtbN's `win64-gpl-shared` / `linux64-gpl-shared`: its libraries are stored once instead of inside both programs, which halves FFmpeg's size, and they're copied from beside the programs or from `../lib`. A static build works too. Not FFmpeg from a package manager (apt, Homebrew): it depends on the system's libraries. HiveLive needs a GPL build (software H.264 encoding uses x264). Without `--ffmpeg`, the build uses FFmpeg from PATH.
- **`--node`:** the Node binary to bundle (default: the one running the script). `--out` picks the folder.
- **Inside:** `hivelive.cmd` (Windows) or `hivelive` (macOS/Linux), `node`, `app/` (the server with only what it loads at runtime, compiled to JavaScript), `web/`, `ffmpeg/bin/`, `README.txt` and the licence.
- **Running it:** the launcher starts HiveLive on http://localhost:8080 and opens it in the browser, or just opens it if it's already running. Its window shows the log; closing it stops HiveLive.
- **Data:** in the usual per-user folder: `%LOCALAPPDATA%\HiveLive` on Windows, `~/Library/Application Support/HiveLive` on macOS, `~/.local/share/hivelive` on Linux. Settings go in `settings.env` there (the same names as `.env`, e.g. `API_PORT=8096`). A packaged build never reads a checkout's `.env`.
- **One platform per build:** Prisma's engine, argon2 and WebTorrent's network modules are native, so build on each OS and CPU you want a package for.
- **Size (Windows x64):** about 385 MB unpacked with a shared FFmpeg build: Node 89 MB, the app 108 MB, FFmpeg 188 MB. To keep it small, the build leaves out the Prisma CLI (HiveLive applies migrations itself), anything only optional peer dependencies pull in, Prisma's engines for other databases and edge runtimes, source maps, type declarations and readmes, and the TypeScript loader.

### Installers

`pnpm package --ffmpeg <folder> --installer` also builds this OS's installer from the portable build (`scripts/installers.mjs`). Each OS builds its own.

#### Windows

`dist/hivelive-<version>-windows-x64-setup.exe` (about 95 MB), with [Inno Setup 6](https://jrsoftware.org/isinfo.php) (`winget install JRSoftware.InnoSetup`; the script finds it, or set `ISCC`). The script is `installer/windows/hivelive.iss`.

- **Per user, no admin prompt:** it installs into `%LOCALAPPDATA%\Programs\HiveLive`; data stays in `%LOCALAPPDATA%\HiveLive`.
- **Start menu:** **HiveLive** starts it in the background if it isn't running and opens it in the browser; **Stop HiveLive** shuts it down. While it's running, the same amber hexagon sits in the tray: **Open HiveLive** and **Stop HiveLive**. Windows may keep a new icon under the hidden-icons arrow until you drag it onto the taskbar.
- **Start at sign-in** (on by default): a shortcut in the Startup folder starts it in the background, with no window. Its log is `logs\hivelive.log` in the data folder.
- **Updating:** run a newer installer. It stops the running HiveLive cleanly first, then replaces the app.
- **Uninstalling** (Settings → Apps) stops it and removes the app and shortcuts. Your data folder stays; delete it yourself if you want everything gone.
- **Unsigned** for now, so Windows SmartScreen warns before it runs (choose **More info → Run anyway**).

#### Linux (.deb)

`dist/hivelive_<version>_amd64.deb` (or `arm64`; about 110 MB), built with `dpkg-deb`. For Debian 11+, Ubuntu 22.04+ and their relatives.

- **Installs** HiveLive into `/opt/hivelive`, the `hivelive` command, a HiveLive entry in the apps menu, and a systemd user service. It needs OpenSSL 3 (`libssl3`, or `libssl3t64` on Ubuntu 24.04+), which `apt install ./hivelive_….deb` adds if it's missing.
- **Data** stays in `~/.local/share/hivelive`, per user.
- **Start at login:** `systemctl --user enable --now hivelive` (and `loginctl enable-linger "$USER"` to keep it running after you log out). The package doesn't switch that on for every user itself. Without the service, the menu entry starts it in the background.
- **Updating:** install the newer `.deb`, then `systemctl --user restart hivelive`. **Removing** (`apt remove hivelive`) keeps your data.

#### macOS (.dmg)

`dist/hivelive-<version>-macos-arm64.dmg` (or `x64`), with **HiveLive.app**, built with `hdiutil`. Drag it to Applications and open it: the first time, it registers a LaunchAgent so HiveLive runs in the background now and at every login, then opens it in the browser. Data is in `~/Library/Application Support/HiveLive`. It's signed ad hoc only (Apple silicon needs a signature to run anything), so Gatekeeper asks first: right-click → **Open**. To remove it: run `HiveLive.app/Contents/Resources/hivelive/hivelive --stop`, delete `~/Library/LaunchAgents/io.github.jack-the-gamer.hivelive.plist` and the app. *Built and tested by the release workflow only (no Mac here).*

#### Starting and stopping

The app side, usable from any build: `--background` starts HiveLive as a hidden process logging to `DATA_DIR/logs/hivelive.log` (or does nothing if it's already running) and returns at once; `--stop` asks a running one to shut down cleanly, through a local pipe only your user can reach (stopping it by killing the process could leave the database half-written); `--open` opens it in the browser.

### Updates

Admins see a notice when a newer HiveLive is published, linking to its release (with the installers), and **Settings → Updates** shows this version and the latest one.

**Update and restart** ([addendum 4](docs/blueprint-addendum-4-in-app-updates.md)) installs it from there, on the Windows installer and on portable builds. HiveLive downloads the release's file for this machine and checks that the release's `SHA256SUMS` was signed by HiveLive's release key and lists that file. Then it installs it and restarts, and the page reloads on the new version. Playback and downloads pause for a minute or two. Nothing installs unless an admin clicks.
- **Windows installer:** runs the new setup silently. It stops HiveLive, replaces it and starts it again.
- **Portable build:** the new build stops this one, swaps its files in (the old ones wait in `.previous/`), and starts it. If it doesn't answer within 3 minutes, the old version goes back. The portable folder must be writable. Afterwards HiveLive runs in the background (`--background`).
- **macOS app, Linux .deb, Docker, a checkout:** Settings → Updates says how to update (replace the app from the .dmg; `sudo apt install` the new .deb; `docker compose pull && docker compose up -d`; `git pull`).
- **The database is copied first.** When a HiveLive using PGlite (the installers, portable builds, Docker lite) starts on a new version, it copies `DATA_DIR/db` to `DATA_DIR/backups/db-before-<version>` before upgrading it, and keeps the two newest copies. To go back: stop HiveLive, replace `DATA_DIR/db` with the copy, and install the earlier version. A Postgres server is yours to back up.
- **Logs:** `DATA_DIR/logs/update.log`.

- **What it sends:** while an admin uses HiveLive, at most once a day (or with **Check now**), one request to GitHub's API for the latest release of `UPDATE_CHECK_REPO` (default `Jack-The-Gamer/HiveLive`), with a generic `User-Agent` and nothing about this server. Drafts and pre-releases are ignored.
- **Turning it off:** the switch in Settings → Updates, or `UPDATE_CHECK=false` (in `.env`, `docker/.env` or `settings.env`), which Settings can't override.
- **The version** comes from `package.json` in a checkout or Docker, and from the package's own marker in an installed build.
- **Release key:** `node scripts/release-key.mjs generate` makes it once. It saves the private key outside the repository and puts the public key in `apps/api/src/lib/release-key.ts`. Add the private key file's contents as the repository secret `RELEASE_SIGNING_KEY`: on GitHub under Settings → Secrets and variables → Actions, or with `gh secret set RELEASE_SIGNING_KEY --body "$(cat <file>)"` (PowerShell: `--body (Get-Content -Raw <file>)`). Then commit `release-key.ts`. The release workflow then signs `SHA256SUMS` (`SHA256SUMS.sig`). A build without a public key, or a release without a signature, can't update from inside the app. Forks with their own releases set `UPDATE_PUBLIC_KEY` with `UPDATE_CHECK_REPO`.

### Releases

`.github/workflows/release.yml` builds every package on its own OS and CPU: Windows x64, Linux x64 and ARM64, macOS Apple silicon and Intel. Each gets its pinned FFmpeg, the portable build (`.zip`/`.tar.gz`), its installer, and a smoke test (`scripts/smoke-package.mjs`: starts it in the background with a throwaway data folder, checks it answers and serves the web app, checks FFmpeg has x264, and stops it with `--stop`).

- **Run it by hand** (Actions → Release → Run workflow) to build and test; the packages are kept as the run's artifacts.
- **Push a tag** `v<version>` matching `package.json` to also draft a GitHub release with every package and a `SHA256SUMS`. Nothing is published until you publish the draft.
- **FFmpeg** is pinned in `scripts/ffmpeg-builds.json`: Windows and Linux use BtbN's GPL shared builds from one dated release, checked against their SHA-256s; macOS builds FFmpeg and x264 from pinned source commits (`scripts/build-ffmpeg-macos.sh`, about 20 minutes, cached between runs). `node scripts/fetch-ffmpeg.mjs --pin` moves the Windows/Linux pin to BtbN's newest build of the same FFmpeg series (dated releases don't last forever; a missing one fails the build with that hint).
- **Runners:** `ubuntu-24.04-arm` (Linux ARM64) and `macos-15-intel` are GitHub-hosted labels; ARM Linux runners may need a public repository or a paid plan.

### End-to-end tests

`pnpm test:e2e` drives a real browser through HiveLive the way a new user would:
1. Create the admin account.
2. First run: make a library folder with the folder browser, add an indexer and the TMDB key (with axe checks on each step).
3. Point HiveLive at the mock qBittorrent in Settings.
4. Search, then download a result.
5. Watch it reach the library.
6. Play it, then resume.
7. Sign out and back in.

It fails on any browser console error or failed request too. Then, on what that leaves behind, it runs the accessibility checks (axe on every main page at desktop and phone widths) and the keyboard tests (skip link, focus after moving between pages, player shortcuts, dialogs).

- **Hermetic:** `apps/e2e/server.ts` starts a throwaway HiveLive on PGlite (in-memory database, a fresh production build of the web app) and the fake indexer, download client and TMDB from `scripts/`. Nothing outside `apps/e2e/.tmp` is touched and nothing reaches the internet. Postgres isn't needed.
- **Needs** FFmpeg (to make the sample video) and an installed Edge (Windows) or Chrome (macOS, Linux), because HiveLive's video is H.264, which Playwright's own Chromium can't play. Set `E2E_BROWSER` to use another channel, `E2E_PORT` for another port (default 3399).
- **When a test fails**, the screenshot, video and trace are in `apps/e2e/test-results`; open a trace with `pnpm --filter @hivelive/e2e exec playwright show-trace <trace.zip>`. To click around the test server yourself: `pnpm --filter @hivelive/e2e serve`, then open http://127.0.0.1:3399.

**CI** runs on every push:
- **Type-checking, unit tests and the web build:** Windows, macOS and Linux.
- **API/worker integration tests:** Linux and macOS. GitHub's Windows machines can't run the Linux containers they need, but `pnpm test` covers Windows locally.
- **Docker:** builds the image and starts both compose files.

### Trying it without Jackett or qBittorrent

The mocks run until you stop them (Ctrl+C), and nothing is actually downloaded.

- **`pnpm mock:indexer`:** a fake indexer listing a few public-domain and Creative Commons films and a CC TV show, with made-up hashes.
  - In **Settings → Indexers → Add**, choose **Torznab (generic)**, URL `http://127.0.0.1:9118/api`, API key `dev-mock-key`.
  - Then search for e.g. "night of the living dead", "bunny" or "pioneer one".
- **`pnpm mock:qbittorrent`:** a fake qBittorrent whose downloads count up to 100% over a minute.
  - In **Settings → Download client**, use URL `http://127.0.0.1:8089`, username `admin`, password `adminadmin`.
  - Then click **Download** on a search result and watch **Downloads**.
- **`pnpm mock:transmission`:** the same for Transmission: choose **Transmission**, URL `http://127.0.0.1:9091`, username `admin`, password `adminadmin`. It takes `--sample` and `--duration` like the qBittorrent mock.

To go all the way to the Library and the player, the mock needs to create real files. First make a short test video with ffmpeg:

```bash
ffmpeg -f lavfi -i testsrc=size=1280x720:rate=30 -f lavfi -i sine=frequency=440 -t 20 -c:v libx264 -pix_fmt yuv420p -c:a aac -strict -2 data/sample.mp4
```

Then start the mock with it:

```bash
pnpm mock:qbittorrent --sample data/sample.mp4 --duration 20000
```

Set the download client's **Save to** folder to an absolute path, such as `C:\…\HiveLive\data\downloads` or `/home/you/HiveLive/data/downloads`. Finished downloads, including a sample `.srt`, get organized into `data/media` (`MEDIA_ROOT`) and appear in the Library.

**Streaming while downloading, without a real swarm:**
1. Run `pnpm mock:indexer`, plus `pnpm mock:qbittorrent` if you want to try Add to library.
2. Run `pnpm mock:seeder`. It shares `data/sample.mp4` (or the videos you name) from this machine. Add `--speed 100` to cap it at 100 KB/s and watch it buffer.
3. Start the app with `PREVIEW_DISCOVERY=magnet-peers` (the `hivelive-dev-mocks` launch entry sets it), so it only talks to the seeder.
4. Turn on **Settings → Streaming**, search for "seeded" and click **Stream**.

**Metadata without a TMDB account:**
1. Run `pnpm mock:metadata`.
2. Point the app at it by adding these lines to `.env` (works on every OS; the `hivelive-dev-mocks` entry in `.claude/launch.json` sets them for you instead):
   - `TMDB_API_URL=http://127.0.0.1:8095/3`
   - `TMDB_IMAGE_URL=http://127.0.0.1:8095/t/p`
   - `ANILIST_API_URL=http://127.0.0.1:8095/graphql`
3. In **Settings → Metadata**, use the mock key `mock-tmdb-key-0123456789`.
4. For subtitles, also set `OPENSUBTITLES_API_URL=http://127.0.0.1:8095/opensubtitles/api/v1` (included in `hivelive-dev-mocks`). In **Settings → Subtitles**, use the key `mock-os-key-1234567890`, optionally with the login `mockuser` / `mockpass`.

The mock only knows a handful of titles, and its data is labelled "(Mock data)".

### Metadata (posters, descriptions, episode names)

- **Anime** comes from AniList and works out of the box (no key).
- **Movies and TV** come from TMDB. Get a free API key at themoviedb.org (Settings → API) and enter it under **Settings → Metadata**. Either the "API Key" or the "API Read Access Token" works. Saving the key looks up everything already in your library.
- **Matching:** after a download is organized, the worker looks it up. A confident match (title and year agree) is applied automatically. Anything ambiguous, like "The Office" US vs UK, is marked **Check match** for an admin to resolve with **Fix match** on the title page.
- **Images:** posters, backdrops and cast photos are fetched by the server and cached in `data/cache/images` (`CACHE_ROOT`). Browsers never contact TMDB or AniList directly.

### Subtitles

- **From the download:** `.srt`/`.vtt` files that come with a download are kept during organizing and placed next to the video (`Title (Year).en.srt`).
  - **Language** comes from the file name: `movie.en.srt`, `movie.eng.srt`, `Subs/2_English.srt`, `English (Forced).srt`, and so on.
  - **Episodes:** each file is matched to its episode by name, folder or episode number.
- **OpenSubtitles:** add a free API key in **Settings → Subtitles** (opensubtitles.com → Profile → API consumers).
  - **Account (optional):** an OpenSubtitles username and password raise the daily download limit.
  - **In the player:** **Find subtitles** lists results with exact-file matches first. These are found with OpenSubtitles' file hash, so their timing is right.
  - **Automatic download (optional):** fetches the first preferred language whenever something is added to the library.
- **Player:** a subtitle picker (your last language choice is remembered in this browser) and a **Timing** control in ±0.25 s steps for subtitles that are out of sync. The server re-times cues and serves every format as WebVTT; older non-UTF-8 SRT files are handled too.
- **Embedded:** text subtitles inside MKV/MP4 files (SRT, ASS, mov_text) are extracted by the worker after organizing, and show as "In file" in the picker. Picture-based subtitles (PGS, VobSub) aren't supported yet.

### Streaming while downloading

- **Turning it on:** an admin switches on **Settings → Streaming**. It's off by default, because HiveLive's server then connects to peers itself. If you use qBittorrent or Transmission behind a VPN, streaming doesn't go through it unless you choose the VPN under **Network connection for torrents** (see [VPNs](#vpns)); otherwise peers see the server's own IP address.
- **Watching:** **Stream** on a search result opens the player. HiveLive fetches the torrent's file list, picks the largest video, and starts playing after the first few seconds have downloaded. Pieces are fetched in order from wherever you're watching, so jumping ahead plays again after a short wait.
  - **Converting:** FFmpeg converts while it reads, as for library files (MKV, AC-3 audio and so on).
  - **Season packs:** a **Video** menu switches to another file in the torrent.
  - **Buffer health:** a badge in the controls shows how much has downloaded and how fast. The seek bar shades the downloaded parts.
- **Add to library:** with the built-in download client, the same torrent carries on as a download, keeping the pieces already fetched. With qBittorrent or Transmission, it's handed to that client, which downloads it again. Either way it's then organized into the Library like any other download.
- **Afterwards:** leaving the player (or 5 minutes without anyone watching) stops streaming and deletes the partial download from `CACHE_ROOT/preview`. The full file is downloaded while you watch, so you need enough free space there for it.
- **Limits:**
  - one stream per user, and `MAX_PREVIEWS` (default 2) at once on the server
  - incoming peer connections use `TORRENT_PORT` (default: a random port; `PREVIEW_TORRENT_PORT`, its old name, still works)
  - subtitles aren't available while streaming: add it to the library first

### Watching

Everything here is per user: each person in the household has their own progress and favorites.

- **Resume:** the player saves your position every 10 seconds, when you pause and when you leave. Opening the video again picks up there, with a **Start over** link. Titles offer **Resume from 12:34** and **Play from start**.
- **Watched:** passing 90% of a video marks it watched. You can also mark a movie, an episode, a season or a whole show watched or unwatched from its page. Marking a show watched skips episodes that haven't aired yet.
- **Next up:** a show's page highlights the episode to watch next and its main button plays it. At the end of an episode, the player lists the releases that can play the next one. The first starts after 10 seconds unless you pick another, pause auto-play, or leave. A torrent nobody is sharing is skipped.
- **Continue Watching:** the top row on Discover has movies you're part-way through and the next episode of shows you're watching (the last 90 days).
- **Favorites:** the heart on a title's page. The Library has a **Favorites** filter and a **Show** filter (Unwatched / In progress / Watched). Posters show a progress bar, a watched tick, and how many episodes are left.
- **Other devices:** your progress reaches your other open tabs and devices right away, over the same live connection as downloads.
- Streams while downloading aren't tracked until the video is in the library.

**Player keyboard shortcuts** (click the video or Tab to it first):

| Key | Does |
|---|---|
| Space or K | Play / pause |
| ← / → or J / L | Back / forward 10 seconds (also on the seek bar) |
| ↑ / ↓ | Volume |
| M | Mute |
| F | Full screen |

Hovering a button shows its shortcut.

### Accessibility

HiveLive aims for WCAG 2.2 AA:
- **Keyboard:**
  - Everything works with the keyboard, with a visible focus ring.
  - The first Tab on a page offers **Skip to content**.
  - After moving to another page, focus goes to its content and the tab title names the page.
  - Dialogs keep focus inside, close with Escape and return focus to where it was.
- **Screen readers:**
  - Controls have names.
  - Search results counts, loading and errors are announced.
  - The player's controls work like standard buttons and sliders.
  - The conversion badge's reasons are read out, not just shown on hover.
- **Contrast:** secondary text was lightened to meet contrast rules.
- **Motion:** the Discover slideshow has a pause button. With "reduce motion" turned on in the OS, it doesn't rotate, and transitions and smooth scrolling are off.

The end-to-end tests check this (`apps/e2e/tests/accessibility.spec.ts` runs axe on every main page at desktop and phone widths, `keyboard.spec.ts` the keyboard behaviour). Automated checks don't catch everything. A screen-reader pass with NVDA or VoiceOver is still worth doing, and issues are welcome.

### New episodes

- **Follow** a show or anime from its page (the bell button). HiveLive fetches its full episode list, so the page also shows episodes you don't have yet: **Find** searches your indexers for one that has aired, and future ones show their air date.
- **Checks:** the worker looks for new episodes of followed shows every 6 hours (`NEW_EPISODE_CHECK_HOURS`), using TMDB for TV and AniList's airing schedule for anime. Ended shows are rechecked weekly. Admins can run a check now from **Settings → Notifications**.
- **Notifications** appear under the bell straight away:
  - "S02E03 is out", with a link that searches for it
  - "S02E03 is ready to watch", once it's in your library, with a link that plays it
  - You only hear about episodes that aired on or after the day you followed, and never twice.
- **Webhook (optional, per user):** Discord, ntfy, or any URL that accepts JSON, in **Settings → Notifications**. HiveLive sends a message when you save, so a typo shows up right away. The URL is stored encrypted and only its host is shown afterwards.
  - Webhooks can't point at the HiveLive server itself (localhost) or link-local addresses; home-network addresses (a self-hosted ntfy) are fine.
  - Set `HIVELIVE_PUBLIC_URL` (e.g. `https://hivelive.example.com`) to include links in webhook messages.
- **Trying it with the mocks:** in `pnpm mock:metadata`, Pioneer One's season 2 is "airing" (an episode a week ago, one today, one next week) and "Mock Anime Three" is releasing.

### Plugins

Plugins add indexers and notification channels HiveLive doesn't have built in (blueprint §11). [`examples/plugins/`](examples/plugins/) has two working ones (a Torznab indexer and a Gotify notifier) and explains how to write your own.

- **Installing:** in **Settings → Plugins**, click **Install from file** and choose the plugin's `.zip`, then switch it on. (Copying the plugin's folder into the plugins folder, `PLUGINS_DIR`, and clicking **Refresh** works too.) Plugins start switched off, and only admins can install them or turn them on. Uploading a newer version updates it; **Remove** deletes it. See [`examples/plugins`](examples/plugins/README.md#installing) for what a plugin `.zip` may contain.
- **Using them:**
  - indexer plugins appear as a type in **Add an indexer**
  - notification plugins appear under **Send to** in **Settings → Notifications**, where each user fills in their own settings (secrets are stored encrypted)
- **Isolation:** each plugin runs in its own worker thread, in a JavaScript context with no access to files, `process` or `require`, and with `eval` turned off. It can only fetch from the hosts its manifest lists, plus the addresses typed into its settings (an indexer's URL, a notification plugin's URL fields, which get the same checks as webhooks).
- **Automatic switch-off:** HiveLive switches a plugin off when it hangs (15 s), crashes, runs out of memory (64 MB), fails to load, reaches for an undeclared host, or returns results in the wrong shape. **Settings → Plugins** shows the reason.
- **Caveat:** the isolation is meant to stop careless plugins, not to guarantee safety against one written to do harm. Only install plugins you trust.
- **Not yet:** metadata plugins (they're recognized but can't be switched on), and installing from a URL.

### Discover

- **Layout:** a hero carousel of trending titles, then Continue watching, your personal rows, Recently added (from your library), Trending movies, Trending TV and Trending anime.
- **Data:** trending lists come from TMDB and AniList and are cached for an hour. Movie and TV rows need the TMDB key; the anime row always works.
- **Clicking a title:** it opens a quick look. Titles you already have link to the Library, and anything else offers **Find downloads**, which opens Search with the title filled in. Movies include the year; anime use the romaji title, which is how releases are usually named.
- **For you** (blueprint §10, per user, nothing clever or hidden):
  - **Because you watched X:** for up to three of the last five titles you finished, the provider's recommendations (TMDB for movies and TV, AniList for anime).
  - **Because you like <genre>:** your top genres, counting favorites twice and finished titles once, filled with popular titles from that genre.
  - Titles you already have are left out, and each title appears in one row only. A row needs at least three titles to show.
  - **Trending rows** move titles that share your top genres up by a few places; everyone else sees the plain order.
  - Recommendation and genre lists are cached for a day; the rows are worked out per user each time.

### Accounts

- **People:** an admin adds and removes members in **Settings → People**. A new person is a member: they can search, watch and follow shows, and they can't change server settings. You can't remove yourself or the last admin.
- **Two-factor:** anyone can turn it on in **Settings → Account**. HiveLive shows a key for an authenticator app and eight one-time recovery codes. An admin can turn someone else's two-factor off from People if their phone is lost.
- **Lockout:** five wrong passwords or codes lock that account for 15 minutes. An admin can unlock it early. A wrong username still looks like a wrong password.
- **Authelia or Authentik:** with `TRUST_PROXY=true`, set `AUTH_PROXY_HEADER` to `Remote-User` or `X-authentik-username` and make the proxy overwrite that header. The proxy's sign-in is enough; HiveLive's own two-factor is skipped. Create the admin in HiveLive first.

### First run

Right after the admin account (and the acknowledgment that HiveLive comes with no content sources), the admin gets three short steps, then lands on Search ([addendum 2, phase E](docs/blueprint-addendum-2-one-app.md#phase-e--first-run)). Each can be skipped, and all of it is in Settings later.

1. **Library folder:** where finished downloads are organized. Type a path or **Browse…** the server's drives and folders (and make a new one). If the folder is on another drive than the downloads, the built-in client's download folder moves to `HiveLive Downloads` next to it, so finished files are hardlinked instead of copied (the path is editable).
2. **Indexers:** a Torznab address, Prowlarr or Jackett, or an indexer plugin installed in Settings → Plugins.
3. **Movie and TV details:** the TMDB key, with what's missing without it. Anime needs no key.

- **Library folder later:** Settings → Library folder. Changing it doesn't move anything: new files go to the new folder, and files already in the library keep playing from where they are.
- **`MEDIA_ROOT`:** when it's set (the Docker images set it to `/data/media`), the library folder is fixed and first run just shows it. Mount your media folder there instead. Leave it unset to choose the folder in the browser.
- **Installs set up before first run existed** don't see it.

### The built-in download client

HiveLive downloads and seeds torrents itself, with the same engine that streams while downloading. It's used whenever no other client is chosen, so a fresh install can download with nothing else set up.

- **Where files go:** `downloads/` in the data folder (`DOWNLOADS_ROOT`; `/data/downloads` in Docker), one folder per torrent named by its hash. **Settings → Download client** can pick another folder; keep it on the same drive as the library so finished files are hardlinked rather than copied. No path mapping is ever needed.
- **Speed limits:** download and upload limits in the same place. They cover streaming too.
- **Restarts:** downloads and seeding carry on after a restart, without downloading or checking files again (each torrent's progress is saved in the database).
- **Incoming peers:** outgoing connections only, unless you set `TORRENT_PORT` and forward that port, or turn on **Open a port on the router** (UPnP or NAT-PMP). Seeding works better with an open port.
- **Seeding:** Settings can pause a finished torrent after an upload ratio or a number of hours. A title you share to the people's library keeps seeding. **Downloads at once** holds further downloads until one finishes.
- **VPNs:** choose the VPN's connection in Settings, with a kill switch. See [VPNs](#vpns).
- **When to use qBittorrent or Transmission instead:** hundreds of torrents, very fast connections, finer seeding rules, or when the API and worker run as separate processes (`--role`), where the built-in client isn't available.

### VPNs

If you already use a VPN on the machine HiveLive runs on (a provider's app, or WireGuard), **Settings → Network connection for torrents** keeps torrent traffic on it, like qBittorrent's "network interface" setting ([addendum 3](docs/blueprint-addendum-3-vpn.md)).

- **What it covers:** downloads, seeding and streaming. Metadata, subtitles, artwork and indexers stay on the normal connection. With qBittorrent or Transmission, it covers streaming only; set the same thing in that client for its downloads.
- **Kill switch:** HiveLive checks the connection every couple of seconds. If it goes down (or loses its address), every torrent stops with its progress saved, and Downloads tells everyone why; nothing falls back to the normal connection. When the connection is back, downloads carry on.
- **Status:** the connection's name, its address, whether it's up, whether the kill switch has paused anything, and the listening port. HiveLive never asks an outside service what your address is.
- **How:** the torrent engine runs in a process of its own, where every connection it makes is bound to the VPN connection's address (peers, trackers, DHT, incoming connections). Switching the setting restarts that process; downloads carry on.
- **Limits:**
  - Use a VPN that carries all traffic (most do by default). If it doesn't route an address, connections to it fail rather than going out the normal way.
  - Tracker names are looked up through the machine's normal DNS.
  - uTP and WebRTC peers are off while a connection is chosen, so some swarms have fewer peers. Local peer discovery is off too.
  - IPv4 only.
- **Docker:** a container sees its own connections, not the host's. Run HiveLive's container behind a VPN container (Gluetun is common) instead.
- **Tested** on Linux by `pnpm test:vpn` (two Docker networks; checks every connection's source address and the kill switch).

### How downloads flow

1. **Download** on a search result sends the magnet or .torrent link to the download client (the built-in one, unless qBittorrent or Transmission is chosen), tagged (or labelled, in Transmission) `hivelive`.
2. The worker checks the client every 2 seconds and saves progress to the database.
3. Each change is published as an event (within the process, or through Postgres notifications when the API and worker run separately); the API relays it to open browsers over Socket.IO (`/socket.io`).
4. When a download finishes, the worker's `organize-library` job:
   - reads the title, year and season/episode from the release name
   - hardlinks the video into `MEDIA_ROOT`, as `Movies/Title (Year)/…`, `TV/Show/Season 01/Show - S01E02.ext` or `Anime/…`
   - adds it to the Library

   A hardlink uses no extra space, and the download client keeps seeding. Files are copied instead when the download and library folders are on different drives.
5. If qBittorrent or Transmission reports paths HiveLive can't open (Docker, another machine), set a **path mapping** under Settings → Download client. Then click **Retry organizing** on the download. (The built-in client never needs one.)

Downloads are shared across the household: every signed-in user sees all of them. Pausing, resuming and removing one is for the person who added it, or an admin.

**Playback:** the player checks what this browser can decode and picks the lightest option (shown as a badge in the controls; hover it for the reason):
- **Direct play:** MP4/WebM files the browser handles stream as-is, with HTTP byte ranges.
- **Repackaging / Converting audio:** the video stream is copied into HLS, and audio is converted to AAC if needed (e.g. AC-3, DTS). Used for MKV files and for switching audio tracks. Cheap on the CPU.
- **Converting video:** anything else (10-bit H.264, HEVC in Firefox, old codecs) is transcoded to H.264 (8-bit, at most 1080p). `MAX_TRANSCODES` (default 3) limits how many run at once; another viewer gets "already converting as many videos as it can" until one ends or sits idle for 15 seconds. See [How many conversions at once](#how-many-conversions-at-once).
  - **On a GPU** when there is one: NVIDIA (NVENC), Intel (Quick Sync), Intel/AMD on Linux (VA-API), Apple (VideoToolbox) or AMD on Windows (AMF).
    - HiveLive tests each with a one-second encode at startup and uses the first that works. Set `HW_ACCEL` to choose (`none` for the CPU only), and `HW_ACCEL_DEVICE` for another VA-API device.
    - If a GPU conversion fails, it's redone on the CPU. After three failures in a row the GPU is left alone until restart.
  - **On the CPU** otherwise (libx264). The player warns when it's converting video above 1080p this way, since a slow server may not keep up.
  - **Settings → Playback** shows the FFmpeg version and the encoder in use. The player's status badge names it too.
- Conversions are written to `CACHE_ROOT/transcode` and deleted 30 minutes after the last viewer leaves. Seeking past what's converted restarts the conversion from there.

### How many conversions at once

`pnpm bench:transcodes` runs 1, 2, 3… conversions side by side, with the same encoder and settings as playback, and says how many keep running at least 1.5× faster than playback. Use that for `MAX_TRANSCODES`. It makes a 1080p test video; real films (especially 4K or HEVC) are harder, so pass one of yours with `--file`. Other options: `--max 6`, `--seconds 15`, and `--hw` to try another encoder (same values as `HW_ACCEL`).

With Docker, run it inside the container:

```bash
docker compose -f docker/docker-compose.yml exec hivelive node --import tsx ../api/src/bench-transcodes.ts --file /data/media/Movies/Some.Film.mkv
```

```bash
docker compose -f docker/docker-compose.lite.yml exec hivelive node --import tsx ../api/src/bench-transcodes.ts
```

For example, a desktop with an NVIDIA GPU kept 4 conversions of the test video above 4× playback speed on NVENC, and 4 above 2.7× on its 16-thread CPU.

## P2P index

HiveLive can search a library built from what people choose to share, alongside Jackett, Prowlarr or Torznab. It is off until an admin turns it on under **Settings → P2P index**. There is no account and no central server. Opted-in HiveLives find each other on the public BitTorrent DHT and exchange titles and torrent ids directly. HiveLive stores those listings locally, under a key fingerprint, and not video files, file paths, account names or peer addresses. The exchange is signed and encrypted. A seeder count is how many installs say they are seeding, and how many still list it. The DHT is asked about a torrent only when that release is about to play. A size that cannot be the claimed picture sorts down and stays listed. A file that didn't match its claim is remembered on this install and sorts last. This install keeps at most 8,000 listings.

- **Share your library** publishes the whole library, or only the titles you tick, and asks your download client to keep seeding those torrents. Only finished downloads that still have a torrent id can be listed. Search then includes what other opted-in HiveLives have exchanged with this one. Pause seeding stops the upload and stops advertising you as a seeder; the titles stay listed. Turning sharing off removes your listings.
- A peer can see this machine's network address, as with any swarm, and not who you are. `P2P_INDEX_PORT` (default: a free port) is the port other HiveLives connect to. Forwarding it helps people behind the same kind of router reach you. Dialing out still shares with peers you can reach.
- Search results from the index are badged **P2P Library** and are kept when the same torrent also came from a public indexer.
- Transfers go peer to peer through the download client. Turn on that client's protocol encryption if you want the transfer encrypted. HiveLive does not see the file.

## Layout

```
apps/
  server/    HiveLive's entry point: the API, worker and web app in one process (--role splits them)
  api/       Fastify REST API and realtime events
  worker/    Background jobs (organize library, fetch metadata, ...)
  web/       React + Vite + Tailwind single-page app
packages/
  db/        Prisma schema, migrations, and client
  indexer-adapters/  Jackett, Prowlarr and Torznab clients (plugin interface, blueprint §11)
  torrent-clients/   The torrent engine (WebTorrent) for streaming and the built-in download client, and the qBittorrent and Transmission clients
  metadata-adapters/ TMDB and AniList clients, title matching, and the enrichment logic
  media/     FFmpeg: probing, HLS conversion, subtitle extraction
  plugins/   Plugin manager and sandbox (worker threads, checked fetch)
  runtime/   Sessions/caches/events store and job queue, both in the database
  shared/    Types and zod schemas shared by API and web
docker/      The image, the standard and lite compose files, and the dev Postgres
docs/        Concept, blueprint, and addenda
examples/plugins/  Example plugins and how to write one
```

## Differences from the blueprint so far

- The Prisma schema lives in `packages/db` (not `apps/api/prisma`) so the API and worker share one client.
- No Redis or BullMQ (blueprint §3; addendum 2, phase A): sessions, caches and rate limits are rows in a `KvEntry` table (so there's no `Session` table), jobs are rows in `BackgroundJob`, and events between separate processes use Postgres `LISTEN`/`NOTIFY`.
- The API, worker and web app run as one process by default (blueprint: separate containers); `--role` splits them.
- Lite mode uses PGlite (Postgres in WebAssembly) instead of SQLite, so it keeps the one Postgres schema, its migrations and Postgres-only features such as text arrays. Its migrations run on start from the same migration files, recorded in `_hivelive_migrations` (Prisma's migrate needs a database server).
- Stored credentials use AES-256-GCM (Node's built-in crypto) instead of libsodium secretbox.
- Prowlarr is searched through its own REST API rather than Torznab, so one entry covers all its indexers.
- Download progress is polled by the worker (not the API), so finished downloads are noticed even with no browser open.
- Adding a download is `POST /api/v1/downloads { resultId }`. Library entries are created by organizing, not by a `POST /library` endpoint.
- No TVDB, fanart.tv or OMDb yet: TMDB covers episodes well, and the others need paid or extra keys. Ratings are TMDB/AniList scores, not IMDb/Rotten Tomatoes.
- Title matching is HiveLive's own scorer (title similarity plus year), not a library. TV episode lists and air dates come from TMDB.
- API and worker run TypeScript directly with `tsx`, including in Docker (no separate build step yet).
- Docker uses one image for everything (blueprint: separate Dockerfiles), and HiveLive serves the web app itself (blueprint: a separate proxy container); bring your own reverse proxy for HTTPS. The image is Debian-based rather than Alpine, for Prisma and argon2's native builds.
- The Docker stack keeps media and downloads in one `/data` mount (blueprint: separate `media` and `downloads` volumes), because hardlinks don't work across mounts.
- The WebTorrent engine runs inside the API process (blueprint: in the worker), so its streams can be served without a hop between processes. The player polls the stream's status every 2 seconds instead of subscribing over Socket.IO.
- HiveLive has its own download client (addendum 2, phase B; blueprint: qBittorrent or Transmission only). It's WebTorrent, the engine streaming already used, so "Add to library" keeps the streamed torrent. With qBittorrent or Transmission, "Add to library" downloads the torrent again there, since that client may run on another machine. The WebTorrent engine runs in the one HiveLive process, so the built-in client isn't available when the API and worker run separately (`--role`).
- "Because you watched X" shows one row per title (up to three) rather than one interleaved row, and there's no Settings page for starring genres yet: genre rows come from favorites and watch history (blueprint §10, "new releases followed").
- Plugins: the built-in adapters (Jackett, Prowlarr, TMDB...) implement the same interfaces but run in-process, not in the sandbox. A plugin that throws an error stays on (the error is shown like any adapter error); hanging, crashing or misbehaving switches it off (blueprint: any throw disables it). Plugins are installed by uploading a `.zip` (or copying a folder); there's no install from a URL, so the server never fetches plugin code.
- Webhooks are set per user (Settings → Notifications) rather than per followed show (blueprint: a webhook URL on each `NotificationRule`). New episodes come from re-reading followed shows' episode lists on TMDB/AniList, not from TVDB/TMDB calendars.
- Watch progress is saved per media file (`PUT /api/v1/watch/files/:fileId/progress`), since that's what the player knows; the server works out whether it's a movie or an episode. Favorites are `PUT`/`DELETE /api/v1/watch/favorites/:id` (blueprint: `POST`/`DELETE /favorites/:id`).
- Hardware acceleration is detected by test encodes (not by probing devices), and decoding falls back to the CPU per file when the GPU can't decode a codec. The image includes Intel's VA-API driver, so in Docker Intel GPUs are best used through VA-API; QSV is only tried if VA-API isn't available.
- Conversion uses fMP4 HLS (not MPEG-TS) and one FFmpeg process per viewer, started at the seek position. Playlists aren't pre-generated for the whole file.
- Using React 19 (the blueprint says 18) and Tailwind v4. shadcn/ui isn't added yet; there are a few small hand-written components in `apps/web/src/components/ui.tsx`.
- The P2P index (addendum 1) is an opt-in people's library. Peers find each other on the public DHT and exchange titles and infohashes. There is no account and no central index. Releases are ordered by who is seeding and listing them, and that order never hides a release. Each install signs its listings and the exchange is encrypted. A seeder count is that install's own claim. It is checked against the swarm only for the one torrent about to play. There is no reward for sharing. Protocol encryption of the file transfer is the download client's setting.
- Search shows one entry per film, and one per show with seasons and episodes under it. Every release stays listed.
- Accounts: optional two-factor, a 15-minute lock after five wrong attempts, and Settings → People for an admin to add and remove members. `AUTH_PROXY_HEADER` signs people in from Authelia or Authentik when `TRUST_PROXY=true`.

## Legal use

HiveLive is a generic tool, like the download clients and indexer managers it works with. It comes with no indexers, trackers or content of its own, and it doesn't host or redistribute anything: you add the indexers you use, and downloads happen on your own machine, through HiveLive's built-in client or your own qBittorrent or Transmission. The optional P2P index is empty until you turn it on, and it only lists what HiveLive installs that have opted in choose to publish. Torrenting is legal for plenty of things (public-domain films, Creative Commons media, Linux distributions, things you own), but what's legal depends on where you live and what you download, and that's up to you. HiveLive asks you to acknowledge this when you set it up. See [`docs/blueprint.md`](docs/blueprint.md) §18.

## Licence

Copyright (C) 2026 Jack-The-Gamer

HiveLive is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

If you run a modified version of HiveLive for other people over a network, the AGPL asks you to offer them its source code.
