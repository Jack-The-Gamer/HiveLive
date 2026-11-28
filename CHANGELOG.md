# Changelog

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
