# HiveLive

Self-hosted media manager: search your own indexers, stream, and keep a clean library with metadata.
Design docs live in [`docs/`](docs/) — start with [`docs/blueprint.md`](docs/blueprint.md).

**Status:** Phase 1 in progress.
- **Phase 1 is complete:**
  - foundations: login and first-run setup
  - indexer settings (Jackett, Prowlarr, generic Torznab) and unified search
  - qBittorrent downloads with live progress
  - automatic organizing into the library
  - Library and title pages
  - browser playback with seeking
- **Phase 2 is complete:**
  - metadata (posters, backdrops, descriptions, genres, ratings, cast and episode names from TMDB/AniList)
  - automatic matching with a Fix match picker, and the image cache
  - the Discover page
  - subtitles (kept from downloads, searched and fetched from OpenSubtitles, with a timing adjustment in the player)
- **Next, Phase 3:** streaming while downloading (WebTorrent), and on-the-fly conversion with FFmpeg for files browsers can't play.

## Requirements

- Node.js 20.12+ (developed on 24)
- pnpm 10 (`npm install -g pnpm`)
- Docker Desktop (for Postgres + Redis in development)

## First-time setup

```bash
pnpm install
pnpm env:init      # creates .env with random secrets
pnpm db:up         # starts Postgres + Redis in Docker
pnpm db:migrate    # applies database migrations
```

## Daily development

```bash
pnpm db:up   # if Docker containers aren't running
pnpm dev     # API on :3000, worker, and web on http://localhost:5173
```

Open http://localhost:5173. On a fresh database you'll see the first-run screen to create the admin account.

| Command | What it does |
|---|---|
| `pnpm typecheck` | Type-check every package |
| `pnpm test` | API tests (uses a separate `hivelive_test` database and Redis DB 15) |
| `pnpm db:migrate` | Create/apply a migration after editing `packages/db/prisma/schema.prisma` |
| `pnpm db:studio` | Browse the database in Prisma Studio |
| `pnpm db:down` | Stop the Docker containers (data is kept in volumes) |
| `pnpm mock:indexer` | Fake Torznab indexer for trying Search without Jackett (see below) |
| `pnpm mock:qbittorrent` | Fake qBittorrent for trying Downloads without a real client (see below) |
| `pnpm mock:metadata` | Fake TMDB + AniList on port 8095 (see below) |

### Trying it without Jackett or qBittorrent

Both mocks run until you stop them (Ctrl+C) and nothing is actually downloaded.

- `pnpm mock:indexer`: a fake indexer listing a few public-domain and Creative Commons films with made-up hashes. In **Settings → Indexers → Add**, choose **Torznab (generic)**, URL `http://127.0.0.1:9118/api`, API key `dev-mock-key`. Then search for e.g. "night of the living dead" or "bunny".
- `pnpm mock:qbittorrent`: a fake qBittorrent whose downloads count up to 100% over a minute. In **Settings → Download client**, URL `http://127.0.0.1:8089`, username `admin`, password `adminadmin`. Then click **Download** on a search result and watch **Downloads**.

To go all the way to the Library and the player, the mock needs to create real files. Make a short test video with ffmpeg, then start the mock with it:

```bash
ffmpeg -f lavfi -i testsrc=size=1280x720:rate=30 -f lavfi -i sine=frequency=440 -t 20 -c:v libx264 -pix_fmt yuv420p -c:a aac -strict -2 data/sample.mp4
```

```bash
MOCK_QBIT_SAMPLE="$PWD/data/sample.mp4" pnpm mock:qbittorrent
```

Set the download client's **Save to** folder to an absolute path such as `…/HiveLive/data/downloads`. Finished downloads then get organized into `data/media` (`MEDIA_ROOT`) and appear in the Library.

**Metadata without a TMDB account:**
1. Run `pnpm mock:metadata`.
2. Start the app with these overrides (the `hivelive-dev-mocks` entry in `.claude/launch.json` sets them for you):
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
- **Not yet:** subtitles embedded inside MKV files need ffmpeg to extract, which comes with Phase 3.

### Discover

- **Layout:** a hero carousel of trending titles, then rows for Recently added (from your library), Trending movies, Trending TV and Trending anime.
- **Data:** trending lists come from TMDB and AniList and are cached for an hour. Movie and TV rows need the TMDB key; the anime row always works.
- **Clicking a title:** it opens a quick look. Titles you already have link to the Library, and anything else offers **Find downloads**, which opens Search with the title filled in. Movies include the year; anime use the romaji title, which is how releases are usually named.
- **Not yet:** "Because you watched…" and genre-based rows (blueprint §10) need watch history, which arrives with tracking in Phase 4.

### How downloads flow

1. **Download** on a search result sends the magnet or .torrent link to qBittorrent, tagged `hivelive`.
2. The worker checks qBittorrent every 2 seconds and saves progress to the database.
3. Each change is published on Redis; the API relays it to open browsers over Socket.IO (`/socket.io`).
4. When a download finishes, the worker's `organize-library` job:
   - reads the title, year and season/episode from the release name
   - hardlinks the video into `MEDIA_ROOT`, as `Movies/Title (Year)/…`, `TV/Show/Season 01/Show - S01E02.ext` or `Anime/…`
   - adds it to the Library

   A hardlink uses no extra space, and qBittorrent keeps seeding. Files are copied instead when the download and library folders are on different drives.
5. If qBittorrent reports paths HiveLive can't open (Docker, another machine), set a **path mapping** under Settings → Download client. Then click **Retry organizing** on the download.

Downloads are shared across the household: every signed-in user sees all of them.

**Playback:**
- Library files stream with HTTP byte ranges, so seeking works.
- MP4/WebM play everywhere; MKV usually plays in Chrome and Edge.
- Other formats need the on-the-fly conversion planned for Phase 3.

## Layout

```
apps/
  api/       Fastify REST API (auth, health; more routes per roadmap phase)
  worker/    BullMQ background jobs (organize library, fetch metadata, ...)
  web/       React + Vite + Tailwind single-page app
packages/
  db/        Prisma schema, migrations, and client
  indexer-adapters/  Jackett, Prowlarr and Torznab clients (plugin interface, blueprint §11)
  torrent-clients/   qBittorrent Web API client (Transmission later)
  metadata-adapters/ TMDB and AniList clients, title matching, and the enrichment logic
  shared/    Types and zod schemas shared by API and web
docker/      Dev Compose stack (Postgres + Redis)
docs/        Concept, blueprint, and addenda
```

## Differences from the blueprint so far

- The Prisma schema lives in `packages/db` (not `apps/api/prisma`) so the API and worker share one client.
- Login sessions are stored only in Redis, so there's no `Session` table.
- Stored credentials use AES-256-GCM (Node's built-in crypto) instead of libsodium secretbox.
- Prowlarr is searched through its own REST API rather than Torznab, so one entry covers all its indexers.
- Download progress is polled by the worker (not the API), so finished downloads are noticed even with no browser open.
- Adding a download is `POST /api/v1/downloads { resultId }`. Library entries are created by organizing, not by a `POST /library` endpoint.
- No TVDB, fanart.tv or OMDb yet: TMDB covers episodes well, and the others need paid or extra keys. Ratings are TMDB/AniList scores, not IMDb/Rotten Tomatoes.
- Title matching is HiveLive's own scorer (title similarity plus year), not a library. TV episode lists and air dates come from TMDB.
- API and worker run TypeScript directly with `tsx`; production Docker images come in a later phase.
- Using React 19 (the blueprint says 18) and Tailwind v4. shadcn/ui isn't added yet; there are a few small hand-written components in `apps/web/src/components/ui.tsx`.
