# HiveLive — Networked Media Manager
## Project Blueprint Addendum 2: One App (installer → add indexers → go)

Status: **accepted; Phases A to E done (2026-11-28).** Decisions 1 and 2 are settled; 3–6 are open. Where this conflicts with
`blueprint.md`, the decisions in [Decisions](#decisions) settle it.

## Goal

Someone with no Docker, no qBittorrent and no Jackett should be able to:

1. download an installer for Windows, macOS or Linux and run it,
2. open HiveLive, create the admin account, pick a media folder,
3. add their indexers,
4. search, download, watch.

Everything HiveLive needs runs inside the one app. External tools (qBittorrent, Transmission, Prowlarr, Jackett,
a Postgres server) stay supported for people who already have them, but none is required.

## Where we are

Most of the pieces exist:

| Needed for "one app" | Today |
|---|---|
| One process, no database server | **Done (Phase A):** `apps/server` runs API + worker + web in one process; with no `DATABASE_URL` it uses PGlite. |
| A torrent engine inside HiveLive | **Done (Phase B):** `TorrentEngine` (WebTorrent) streams and runs the built-in download client. |
| Indexers without Jackett/Prowlarr | Generic Torznab works for sites that offer a Torznab API. **Done (Phase C):** indexer plugins install from the browser. |
| Video conversion | Needs FFmpeg installed separately (Docker images include it). |
| Install | Docker Compose, or from source with Node + pnpm. |

What's missing: a built-in download client, adding indexers from the browser, bundled FFmpeg, packaging, and a
first-run flow that ties it together. Addendum 1 already assumes HiveLive itself seeds ("HiveLive client seeds files
using a P2P protocol (e.g., WebTorrent…)"), so the built-in client also finishes that design.

## Phases

Each phase ships on its own and keeps the Docker setups working.

### Phase A — One runtime (drop Redis) — done

Make the standard setup the same app as lite mode, just pointed at a Postgres server.

- Jobs: `DbJobs` on Postgres (it already claims jobs safely across processes, and handles schedules).
- Events between processes: Postgres `LISTEN`/`NOTIFY` behind `KeyValueStore.publish`/`subscribe`.
- Key-value data (sessions, caches, rate-limit counters): a table, or memory with the same persistence lite uses.
- One entry point runs API + worker + web. Running the worker separately stays possible (`--role api|worker`) for
  big installs.
- Remove `ioredis`, `bullmq`, the Redis container, and the second test run (`pnpm test:lite` folds into `pnpm test`
  with a PGlite variant).

As built:
- `DbStore` keeps every key in a `KvEntry` table on both databases (no memory variant, no `sessions.json`), so
  there's one store to test. Events reach this process directly and other processes through `NOTIFY`; messages
  too big for a notification go through a short-lived key.
- `apps/lite` became `apps/server`, the one entry point (`--role`, `--lite`). It applies migrations on start for
  Postgres too, and creates `master.key` when `HIVELIVE_MASTER_KEY` isn't set.
- Docker: one image (`docker/Dockerfile`). The standard compose file is HiveLive + Postgres; Caddy and the
  separate web, API, worker and Redis containers are gone, since HiveLive already served the app with the same
  security headers. HTTPS is the user's reverse proxy.
- `pnpm test:lite` stays as its own command, because it's what runs the integration tests without Docker (CI on
  Windows, and anyone without Docker). It now differs from `pnpm test` only in the database.

Why first: one runtime halves what every later phase has to support, and it puts the torrent engine and the
downloads in the same process (Phase B needs that).

### Phase B — Built-in download client (the default) — done

A `BuiltinClient implements TorrentClient`, sharing one WebTorrent engine with previews.

- **Default** in first-run setup and Settings → Download client ("Built in (recommended)"). qBittorrent and
  Transmission move under "Use an external download client".
- **Persistence:** the `Download` row stores the torrent's metadata (info dictionary) once known; on start every
  unfinished or seeding torrent is re-added. Save a piece bitfield so restarts don't re-check every file.
- **Settings:** download/upload limits, max active downloads, listening port + UPnP/NAT-PMP, seeding rules (ratio,
  time, or "seed what I share to the P2P index").
- **Events, not polling:** progress comes from the engine; `download-sync.ts` keeps polling only for external clients.
- **With `--role api|worker`,** the engine lives in the API process (previews need it there) while download sync
  runs in the worker. Either move download handling for the built-in client into the API role, or require
  `--role all` for the built-in client. Decide when building it.
- **Preview → Add to library** keeps the same torrent instead of downloading it again.
- **No path mappings** for the built-in client: files are on HiveLive's own disk. Downloads go to
  `<data>/downloads`, so hardlinks into `<data>/media` work.
- **Limits to state plainly in the UI/README:** fine for a household; for hundreds of seeding torrents or very fast
  connections, an external client is better. Binding torrent traffic alone to a VPN interface is not something
  WebTorrent exposes; with the built-in client, route the whole app through the VPN (or use an external client).
  (Superseded by addendum 3: the engine runs in its own process, which can be bound to a VPN's connection.)

As built:
- `PreviewEngine` became `TorrentEngine` (`@hivelive/torrent-clients/engine`), and `BuiltinClient` implements
  `TorrentClient` on it. Downloads, organizing and the P2P index use it through the same interface as qBittorrent;
  `resolveClient` picks the saved client, or the built-in one when none is saved (no setup step needed).
- **Role split:** the built-in client needs `--role all` (the default). With `--role api|worker` it's unavailable,
  and Settings and the download sync say so. Big installs that split roles are the ones an external client suits.
- **Persistence:** a `BuiltinTorrent` table (not the `DownloadJob` row, which stays client-neutral): the source and
  .torrent file (encrypted), folder, tags, paused flag, uploaded bytes and the piece bitfield. Restarts trust the
  bitfield (WebTorrent's startup bitfield), so nothing is checked again.
- **Paths:** each torrent goes in `<save folder>/<info hash>/`. A stream kept with Add to library stays in the
  streaming cache folder (`CACHE_ROOT/preview/<hash>`) rather than moving.
- **Pause** stops the torrent in WebTorrent (its own pause only stops new connections) and re-adds it on resume.
- **Settings built:** save folder, download and upload limits. `TORRENT_PORT` (was `PREVIEW_TORRENT_PORT`).
- **Seeding and slots:** a ratio, a number of hours, or both. Either one pauses seeding. A torrent the people's
  library is sharing keeps seeding. `maxActive` holds further downloads until one finishes. Someone's own pause is
  left alone.
- **Port mapping:** off until Settings asks the router, with UPnP or NAT-PMP. Turning it on restarts the torrent engine.
- **Progress:** the built-in client reports a change about once a second. qBittorrent and Transmission are still polled
  every 2 seconds. The built-in client is checked again every 30 seconds in case a report was missed.

### Phase C — Indexers in the app — done

- **Install plugins from the browser:** Settings → Plugins → "Install from file" (a `.zip` with `manifest.json`), and
  optionally "from URL". Same sandbox and admin-only switch as today. This lets users add indexers they choose
  without HiveLive shipping any.
- **First-run step "Add an indexer"** offering: Torznab URL + API key, Prowlarr/Jackett (if they have one), or an
  installed plugin.
- **Not planned:** a Jackett-format site-definitions engine (Decision 2).

As built:
- `POST /settings/plugins` takes the `.zip` as the body (`application/zip`, 2 MB at most); `readPluginPackage`
  checks it in memory (safe paths only, code/manifest/docs file types, 50 files, 5 MB unpacked, a valid manifest
  and its entry) before anything is written. `PluginManager.install` writes it to a hidden folder and renames it
  into place. `DELETE /settings/plugins/:id` removes one, refused while an indexer uses it.
- **Updates:** uploading a plugin whose id is installed replaces it. An update that changes its kind or
  `allowedHosts` is switched off for an admin to review; otherwise it stays on and the new code loads.
- **No install from URL:** the server never fetches plugin code, and an admin can download a zip as easily.
- **The first-run step moves to Phase E**, with the rest of the first-run flow.

### Phase D — Bundle everything and package

- **FFmpeg:** ship per-platform FFmpeg/ffprobe builds inside the package (LGPL/GPL builds are compatible with the
  AGPL). `FFMPEG_PATH` still overrides. Hardware detection (`detectHwAccel`) already copes with whatever the build
  supports.
- **Runtime:** bundle the lite entry with esbuild and ship it with a pinned Node runtime (or a Node single
  executable). Native modules to carry per platform: Prisma's engine (or switch to Prisma's engine-free client with
  the PGlite adapter if it covers our queries), `@node-rs/argon2`, `utp-native`, `node-datachannel`.
- **Builds in CI** for Windows x64, macOS arm64 + x64, Linux x64 + arm64.
- **Installers:** Windows `.exe`/`.msi`, macOS `.dmg`, Linux AppImage + `.deb`. They install HiveLive as a background
  service that starts at login/boot, plus a shortcut (and a tray icon, see Decision 4) that opens it in the browser.
- **Updates:** the app checks for a new release and tells the admin; installing it is a download + run, not silent.
  (Superseded for the Windows installer and portable builds by [addendum 4](blueprint-addendum-4-in-app-updates.md).)
- **Data folder:** the OS's usual per-user place (`%LOCALAPPDATA%\HiveLive`, `~/Library/Application Support/HiveLive`,
  `~/.local/share/hivelive`; see Progress below), changeable in setup. Holds the database, `master.key`, cache,
  plugins; media and downloads default under it.

Progress:
- **D1, portable build — done.** `pnpm package` (`scripts/package.mjs`) builds `dist/hivelive-<version>-<os>-<arch>/`:
  the Node binary, `app/` from `pnpm deploy --prod` (with `prisma generate` run inside it, since deploy skips
  `@hivelive/db`'s postinstall), the built web app, FFmpeg from `--ffmpeg <folder>` with its licence files, and a
  launcher (`hivelive.cmd` / `hivelive`) that sets `HIVELIVE_HOME`. With that set, `apps/server` defaults to
  production, port 8080, the per-user data folder, the bundled web app and FFmpeg, reads `DATA_DIR/settings.env`
  instead of a checkout's `.env`, and `--open` opens the browser (or only does that if HiveLive is already
  running). Everyone gets `media/`, `downloads/`, `cache/` and `plugins/` inside `DATA_DIR` by default now.
  Not bundled with esbuild: the app still runs TypeScript through tsx, like the Docker image. Checked on Windows
  x64 (healthy, web app served, NVENC through the bundled FFmpeg).
- **Data folder (decided):** per user (`%LOCALAPPDATA%\HiveLive`, `~/Library/Application Support/HiveLive`,
  `~/.local/share/hivelive`), not system-wide, so installing needs no admin rights and HiveLive runs as the person
  who installed it. No machine-wide service. A headless box uses Docker. On Linux, `loginctl enable-linger` keeps
  that user's HiveLive running after they log out; it stays their process and their data folder.
- **D2, installers — Windows done; macOS and Linux next (with D3, since they're built and tested on their own OS):**
  - Windows: Inno Setup 6 (`installer/windows/hivelive.iss`, built by `pnpm package --installer`), per user with no
    admin prompt, into `%LOCALAPPDATA%\Programs\HiveLive`; about 95 MB. Start menu "HiveLive" (`--background --open`)
    and "Stop HiveLive" (`--stop`); start at sign-in through a Startup-folder shortcut (`--background`): no
    scheduled task, service wrapper or VBScript needed. Updates stop the running copy first (`PrepareToInstall`);
    uninstalling stops it and keeps the data folder. Tested here: install, background start with no window, a
    second start detected, update while running, uninstall while running, all shortcuts removed.
  - The app side (`apps/server/src/control.ts`): `--background` re-runs the same command detached and hidden, its
    output in `DATA_DIR/logs/hivelive.log` (set aside past 10 MB); `--stop` asks the running one to shut down
    cleanly over a named pipe (Windows) or a socket in the data folder, never by killing it (PGlite could be
    mid-write). `main.ts` answers these before loading the server's modules (under a second on Windows).
  - Packages need a flat `node_modules` with no links for installers and archives: `pnpm deploy` runs with
    `node-linker=hoisted`. (pnpm's usual layout uses junctions, which Inno Setup follows, and its hidden hoisting
    folder linked back into the checkout.) A packaged build is recognised by `hivelive-package.json`, since
    shortcuts can't set `HIVELIVE_HOME`.
  - Linux `.deb` (`dpkg-deb`): `/opt/hivelive`, `/usr/bin/hivelive`, a desktop entry and icons, and a systemd
    user unit (`systemctl --user enable --now hivelive`; not enabled for every user by the package). Depends on
    `libssl3 | libssl3t64`: Prisma's native query engine links OpenSSL 3. FFmpeg's library links are kept as links.
    Tested in Docker: built in `node:22-bookworm`, installed with apt in a clean `debian:bookworm-slim`, started
    in the background as an ordinary user, FFmpeg encoding, `--stop`, removal keeping data. About 108 MB.
    No AppImage yet: the .deb and the portable `.tar.gz` cover it for now.
  - macOS: `HiveLive.app` in a `.dmg` (`hdiutil`), signed ad hoc; opening it registers a LaunchAgent (run at
    login, output to the usual log) and then opens the browser with `--wait --open`. Not tested here (no Mac):
    the release workflow is its first build and smoke test.
  - Unsigned until Decision 5.
- **Tray icon — Windows.** An installed HiveLive (a packaged build; not a checkout, and not Docker) adds the app icon to the notification area: the same amber hexagon and dark play triangle as `apps/web/public/favicon.svg`. **Open HiveLive** opens the browser; **Stop HiveLive** shuts it down the same way `--stop` does. The tray file is a 32-bit BMP `.ico` (`apps/server/assets/hivelive.ico`, from `scripts/icon.mjs`) because Windows Forms cannot load the PNG `.ico` the installers use. Linux and macOS still open HiveLive from the menu entry or the app. `HIVELIVE_TRAY=0` hides it; `HIVELIVE_TRAY=1` shows it in a checkout, for trying it out.
- **D3, CI builds — done, not yet run in CI:** `.github/workflows/release.yml` (manual, or a `v*` tag): Windows x64,
  Linux x64/ARM64, macOS ARM64/Intel, each packaged with its installer, smoke-tested (`scripts/smoke-package.mjs`)
  and uploaded; a tag also drafts a release with `SHA256SUMS`. FFmpeg (`scripts/fetch-ffmpeg.mjs`,
  `scripts/ffmpeg-builds.json`): BtbN's GPL shared builds from one dated release with their SHA-256s for Windows and
  Linux; built from pinned FFmpeg and x264 commits on macOS (decided: no third-party macOS binaries).
- **D4, update check — done.** `UpdateService` (API) asks GitHub's API for `UPDATE_CHECK_REPO`'s latest release
  (drafts and pre-releases excluded) only while an admin uses HiveLive, cached a day (an hour after a failure),
  or on "Check now"; generic `User-Agent`, nothing else sent (§12). Settings → Updates (version, latest, switch);
  a notice for admins, dismissible per version. `UPDATE_CHECK=false` locks it off. Nothing installs itself.
- **Size — done:** 928 MB → 385 MB on Windows x64 (Node 89 MB, `app/` 108 MB, FFmpeg 188 MB).
  - HiveLive applies Postgres migrations itself (`migrateDatabase`: each pending `migration.sql`, recorded in Prisma's
    `_prisma_migrations` with Prisma's checksum and advisory lock, so `prisma migrate dev/status` treat them as their
    own), so the Prisma CLI is a dev dependency and isn't shipped (with its engines, `effect` and TypeScript, ~165 MB).
  - The package keeps only packages reachable from the app (dependencies, optional dependencies, required peers):
    pnpm installs optional peers too. It drops `@prisma/client`'s engines for other databases and edge runtimes
    (~75 MB), source maps, type declarations and readmes.
  - HiveLive's packages are compiled to JavaScript at package time (esbuild, file by file, as tsx did), so `tsx`
    and esbuild aren't shipped; `tsx` is a dev dependency (Docker still runs through it).
  - FFmpeg: a GPL shared build (BtbN `win64-gpl-shared` 9.1 tested: 188 MB, x264 and NVENC working) instead of a
    static "full" build (435 MB), whose libraries are linked into both programs.

### Phase E — First run

One flow, in order: create admin → responsibility acknowledgment (§18) → media folder → add an indexer → optional
TMDB key (with what you lose without it) → done, landing on Search. Everything else keeps its defaults.

As built (2026-11-28):
- **Admin + acknowledgment** stay one screen (`/setup`). Creating the admin sets `AppSetting` `firstRun`
  `{ pending: true }`; `GET /auth/status` says `firstRun` for admins, and the app sends them to `/welcome` until
  they finish or skip (`POST /settings/library/first-run/finish`). Installs set up earlier have no row, so never
  see it. Members never do.
- **Library folder** is now a setting: `LibraryFolder` (`@hivelive/runtime`, `AppSetting` `libraryFolder`), shared
  by the API and worker (`main.ts` makes one; events tell other processes). Precedence: `MEDIA_ROOT` (fixes it:
  Docker) > the chosen folder > the data folder's `media/` (`HIVELIVE_DEFAULT_MEDIA_ROOT`, set by `apps/server`).
  Earlier folders are remembered, so serving, subtitles and deletes accept files in any of them
  (`LibraryRoots.rootOf`); new files go to the current one.
- **Folder browser** (decided 2026-11-28, instead of a typed path only): admin-only `GET/POST
  /settings/library/folders` (drives or `/`, home, `/Volumes`/`/mnt`/`/media`, the data folder; hidden and system
  folders left out; 500 per folder). `POST /settings/library/check` says whether a folder is usable and whether
  downloads are on the same device (`stat().dev`).
- **Downloads follow the library** (decided 2026-11-28): on another drive, the built-in client's folder becomes
  `HiveLive Downloads` beside the library (editable), so organizing hardlinks instead of copying. With
  qBittorrent or Transmission, the step only says to keep them on one drive.
- **Indexers** reuse the Settings form (Torznab, Prowlarr, Jackett, installed plugins); **TMDB** reuses its form.
- Settings → Library folder offers the same choice later. Tests: `apps/api/test/library-folder.test.ts`; the e2e
  happy path goes through first run, with axe on each step.

## Decisions

These are the project owner's to make before the matching phase starts.

1. **Blueprint §18 (seeding). Settled (2026-11-28):** §18 was always a standard for what the HiveLive project
   provides (no hosting, no redistribution as a service), not a limit on a user's own install. Each install may be
   its own BitTorrent client, downloading and seeding for its user, like qBittorrent itself. §2, §15 and §18 are
   reworded to say so; "no bundled indexers or content sources" is unchanged. Phase B is unblocked.
2. **How far "add indexers in the app" goes. Settled (2026-11-28):** Torznab direct + plugins installed from the
   browser (Phase C). No Jackett-format definitions engine for now; if one is ever built, it must not come with
   definitions.
3. **External clients.** Keep qBittorrent as the "advanced" option. Recommended: keep Transmission too until the
   built-in client has been out a release, then decide.
4. **Desktop wrapper.** Settled: background process + browser, with a tray icon on Windows (see Phase D). No Electron.
5. **Code signing.** Unsigned installers trigger Windows SmartScreen and macOS Gatekeeper warnings. Signing needs a
   Windows code-signing certificate and an Apple Developer account (both paid, yearly). *Blocks a smooth Phase D.*
6. **TMDB key.** Metadata needs a user-supplied TMDB key, which is the one remaining setup chore. Keep it optional
   in first run (AniList needs no key for anime).

## What stays

- Docker: one image for both compose files (done in Phase A).
- Cross-platform rules in `CLAUDE.md`, the plugin sandbox, security guards, and both test suites' coverage.
- "No telemetry" (§12) applies to the update check: it fetches the latest release version and sends nothing else.
