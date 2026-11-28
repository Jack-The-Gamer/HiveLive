# HiveLive — Networked Media Manager
## Complete Project Blueprint (Architecture, Stack, Roadmap)

**Version:** 0.1 (MVP Design)
**Audience:** Engineering team building a production-ready MVP
**Scope:** Self-hosted, single-tenant-per-household web app for searching, streaming, and organizing personal media libraries.

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [High-Level Architecture](#2-high-level-architecture)
3. [Tech Stack & Rationale](#3-tech-stack--rationale)
4. [Monorepo & Project Structure](#4-monorepo--project-structure)
5. [Component Breakdown](#5-component-breakdown)
6. [Database Schema](#6-database-schema)
7. [API Surface](#7-api-surface-rest)
8. [Torrent, Streaming & Transcoding Pipeline](#8-torrent-streaming--transcoding-pipeline)
9. [Metadata Enrichment Pipeline](#9-metadata-enrichment-pipeline)
10. [Discovery & Recommendation Engine](#10-discovery--recommendation-engine)
11. [Plugin / Extensibility System](#11-plugin--extensibility-system)
12. [Security, Privacy & Auth](#12-security-privacy--auth)
13. [Deployment (Docker Compose / NAS)](#13-deployment-docker-compose--nas)
14. [Implementation Roadmap](#14-implementation-roadmap)
15. [Challenges & Solutions](#15-challenges--solutions)
16. [UI/UX Wireframes (Text Description)](#16-uiux-wireframes-text-description)
17. [Key Code Snippets](#17-key-code-snippets)
18. [Legal & Ethical Use Statement](#18-legal--ethical-use-statement)
19. [Appendix](#19-appendix)

---

## 1. Executive Summary

HiveLive is a self-hosted web application that unifies three things people currently juggle across separate tools: **Sonarr/Radarr-style library management**, **Jackett/Prowlarr-style indexer aggregation**, and **Jellyfin/Plex-style playback and tracking** — in one cohesive, single-user-friendly product.

Design principles that drive every decision below:

- **Self-hosted first.** No cloud dependency, no telemetry, no forced accounts. Runs on a home server, NAS, or single VPS via Docker Compose.
- **User-managed content only.** HiveLive is an orchestration layer, not a content host. It never bundles, recommends, or scrapes specific illegal sources — it lets users point it at indexers *they* choose and configure (Torznab directly, Jackett/Prowlarr, or indexer plugins they install), exactly like Sonarr/Radarr do today.
- **Progressive by default.** MVP ships with a genuinely usable core loop (search → download → organize → watch) before layering on streaming-while-downloading, recommendations, and plugins.
- **Boring, provable infrastructure.** Postgres, Redis, BullMQ, Fastify, React — nothing exotic. Self-hosters need reliability over novelty.

---

## 2. High-Level Architecture

HiveLive is split into four deployable units: a static **frontend**, a stateless **API/orchestration backend**, a **worker** pool for long-running jobs, and infrastructure (**Postgres**, **Redis**, and the user's existing **qBittorrent/Transmission** instance). Torrent search goes through **Jackett or Prowlarr** rather than reimplementing indexer scraping — this is the same pattern used by Sonarr, Radarr, and Overseerr, and it means HiveLive never has to maintain fragile per-site scrapers itself.

```mermaid
graph TB
    subgraph Client["Client Devices"]
        Browser["Web Browser / PWA"]
    end

    subgraph Edge["Reverse Proxy"]
        RP["nginx / Caddy / Traefik<br/>TLS, gzip, static assets"]
    end

    subgraph App["HiveLive Application Layer"]
        FE["Frontend (React SPA)<br/>served as static build"]
        API["API Server (Fastify)<br/>Auth, REST, WebSocket"]
        WK["Worker Pool (BullMQ)<br/>metadata, transcode, organize, notify"]
    end

    subgraph Data["Data Layer"]
        PG[("PostgreSQL<br/>users, library, history")]
        RD[("Redis<br/>cache, queues, sessions")]
        FS[("Filesystem / NAS mount<br/>media library")]
    end

    subgraph External["External Services (user-configured)"]
        IDX["Jackett / Prowlarr<br/>indexer aggregation"]
        QB["qBittorrent / Transmission<br/>download client"]
        TMDB["TMDB / TVDB / AniList<br/>metadata"]
        OS["OpenSubtitles"]
    end

    Browser <--> RP
    RP --> FE
    RP <--> API
    API <--> PG
    API <--> RD
    API <--> WK
    WK <--> RD
    WK --> FS
    API -- Torznab/REST --> IDX
    API -- WebAPI --> QB
    WK -- REST --> TMDB
    WK -- REST --> OS
    API -- range requests / HLS --> Browser
```

**Request flow in one sentence:** the browser talks only to the API server (REST for CRUD, WebSocket for live download/transcode progress); the API server never blocks on slow external calls — it either serves from Postgres/Redis cache or hands work to a BullMQ worker and returns a job handle immediately.

### Why this shape

- **Frontend/backend separation** lets the frontend be a plain static bundle (trivially cacheable, CDN-able, or served by the same nginx container) while the API stays a single small Node process that's easy to reason about.
- **Workers separate from the API** so a slow metadata fetch, a large transcode, or a library re-scan never blocks a search request or a page load. This is the single most important scalability decision in the design — self-hosted boxes are often underpowered, and a blocked event loop is the most common failure mode in DIY media servers.
- **Jackett/Prowlarr as the indexer layer** instead of bespoke scrapers means HiveLive inherits a mature, actively-maintained normalization layer (Torznab XML) instead of owning brittle site-specific scraping code — and it keeps the choice of *which* indexers to add entirely in the user's hands.
- **qBittorrent/Transmission as the download engine** instead of reinventing torrent-client internals means resumability, ratio/seed management, and bandwidth scheduling come for free from battle-tested software, while HiveLive focuses on the UX layer on top.

---

## 3. Tech Stack & Rationale

| Layer | Choice | Why |
|---|---|---|
| Frontend framework | **React 18 + Vite + TypeScript** | Self-hosted app behind auth doesn't need SSR/SEO, so a plain SPA avoids Next.js server-runtime overhead; Vite gives fast local dev and a trivial static build to serve from any container. |
| Styling | **Tailwind CSS + shadcn/ui (Radix primitives)** | Utility-first speeds up building dense data UIs (tables, filters, grids); Radix gives accessible primitives (dialogs, dropdowns) without a heavy component library tax. |
| Data fetching | **TanStack Query** | Handles caching, background refetch, and optimistic updates for library mutations (favorite, mark watched) with minimal boilerplate. |
| Client state | **Zustand** | Small, unopinionated store for cross-page UI state (active filters, player state) without Redux ceremony. |
| Realtime | **Socket.IO client** | Download %, transcode progress, and "new episode" notifications need push, not polling. |
| Backend runtime | **Node.js 20 LTS + TypeScript** | Same language as frontend (shared types via a `packages/shared` workspace), and the two libraries with the best torrent/media ecosystem support (`webtorrent`, `parse-torrent`, `fluent-ffmpeg`, `subsrt`) are JS-native. |
| Backend framework | **Fastify** | Lower overhead than Express, first-class TypeScript + JSON-schema validation, plugin architecture that maps cleanly onto HiveLive's own service boundaries. |
| ORM | **Prisma** | Type-safe queries, painless migrations, and — importantly for self-hosters — one schema that targets both **PostgreSQL** (recommended, multi-user/NAS) and **SQLite** (zero-dependency single-binary mode for low-power devices). |
| Primary DB | **PostgreSQL 16** (SQLite fallback) | Postgres for concurrent access, full-text search (`pg_trgm`) on library metadata, and JSONB for flexible external-ID storage; SQLite offered as a "lite mode" for Raspberry Pi/NAS installs that don't want a second container. |
| Cache & queues | **Redis 7 + BullMQ** | One piece of infra doing double duty: TanStack-style server cache (search results, metadata lookups) and a real job queue with retries/backoff for downloads, transcodes, and scheduled scans. |
| Torrent search | **Jackett or Prowlarr** (Torznab protocol) | Industry-standard aggregation layer already used by Sonarr/Radarr; HiveLive talks one normalized protocol instead of N scrapers. |
| Torrent download | **qBittorrent Web API** (primary) / **Transmission RPC** (alt adapter) | Mature, resumable, seed-ratio and bandwidth-aware clients; HiveLive orchestrates rather than reimplements. |
| Instant preview streaming | **WebTorrent (server-side, Node)** | For "watch now" before committing to a permanent library entry — sequential piece prioritization enables progressive playback straight from the swarm. |
| Transcoding | **FFmpeg (fluent-ffmpeg) → HLS** | On-demand remux/transcode only when the source codec/container isn't browser-native (e.g., non-fragmented MKV/HEVC); output as HLS segments so `hls.js` / native `<video>` can consume it with seeking. |
| Metadata | **TMDB** (movies/TV), **TVDB** (episode-level fallback), **AniList** (anime), **fanart.tv** (extended art) | Free tiers, generous rate limits, and the de-facto standard used by every major *arr/Jellyfin-adjacent project, so users likely already have API keys. |
| Subtitles | **OpenSubtitles REST API** | Largest open subtitle database with a documented, ToS-compliant API. |
| Auth | **Lucia-style session auth (cookie + Redis session store)**, optional OAuth (Authelia/Authentik hand-off) | Self-hosted apps should default to simple, auditable local auth; OAuth is opt-in for households already running an identity provider. |
| Containerization | **Docker Compose** | The lingua franca of self-hosting; also runs cleanly on Unraid, TrueNAS SCALE, Synology Container Manager. |

### Alternatives considered and rejected

- **Python/FastAPI backend** — a reasonable choice (great for the metadata/ML side), but the torrent ecosystem (`webtorrent`, `parse-torrent`) and streaming-range-request tooling are strongest in Node, and a single-language stack reduces the maintenance surface for a project this scoped. Documented here so the team can revisit if a future recommendation engine needs Python's ML libraries — in which case it becomes a **separate optional microservice**, not a rewrite of the core.
- **Next.js frontend** — dropped in favor of a plain Vite SPA; there's no public content to index for SEO, and keeping the frontend a static bundle simplifies the Docker image and removes an entire Node server process from the deployment.
- **GraphQL API** — REST was chosen for MVP simplicity and cache-ability (HTTP caching, simpler TanStack Query integration); GraphQL is revisited only if the frontend's data-shaping needs get materially more complex (Section 14 flags this as a possible v2 item).

---

## 4. Monorepo & Project Structure

A pnpm workspace monorepo keeps shared types (API contracts, Zod schemas) in sync between frontend and backend without publishing a package.

```
hivelive/
├── apps/
│   ├── web/                      # React + Vite SPA
│   │   ├── src/
│   │   │   ├── pages/            # Search, Library, Item, Player, Discover, Settings
│   │   │   ├── components/       # ui/ (shadcn), media/, filters/, player/
│   │   │   ├── hooks/            # useSearch, useLibrary, useDownloadProgress (socket)
│   │   │   ├── stores/           # zustand stores
│   │   │   ├── lib/              # api client (typed via shared package)
│   │   │   └── main.tsx
│   │   └── vite.config.ts
│   ├── api/                      # Fastify server
│   │   ├── src/
│   │   │   ├── routes/           # auth.ts, search.ts, library.ts, stream.ts, discover.ts
│   │   │   ├── services/         # IndexerService, TorrentService, MetadataService, ...
│   │   │   ├── plugins/          # fastify plugins: auth, rateLimit, socketio, prisma
│   │   │   ├── jobs/             # BullMQ queue + worker definitions
│   │   │   └── server.ts
│   │   └── prisma/
│   │       ├── schema.prisma
│   │       └── migrations/
│   └── worker/                   # BullMQ worker process (separate container)
│       └── src/
│           ├── processors/       # metadataEnrich.ts, transcode.ts, organizeLibrary.ts, scanNewEpisodes.ts
│           └── index.ts
├── packages/
│   ├── shared/                   # zod schemas, TS types shared FE<->BE, indexer/metadata adapter interfaces
│   ├── indexer-adapters/         # Jackett, Prowlarr, generic Torznab implementations
│   ├── metadata-adapters/        # TMDB, TVDB, AniList, fanart.tv, OpenSubtitles
│   └── torrent-clients/          # qBittorrent, Transmission, WebTorrent-engine wrappers
├── plugins/                      # user-installed third-party plugins (see §11)
├── docker/
│   ├── Dockerfile.web
│   ├── Dockerfile.api
│   ├── Dockerfile.worker
│   └── docker-compose.yml
├── pnpm-workspace.yaml
└── turbo.json                    # (optional) task orchestration/caching across the monorepo
```

Keeping `indexer-adapters`, `metadata-adapters`, and `torrent-clients` as isolated packages with a common interface is what makes §11's plugin system possible later without a rewrite — the "built-in" adapters and "user-installed" plugins implement the exact same TypeScript interface.

---

## 5. Component Breakdown

### 5.1 Frontend Pages

| Route | Purpose | Key components |
|---|---|---|
| `/login` | Local auth (first-run creates the admin account) | `LoginForm`, `FirstRunSetup` |
| `/discover` | Landing page: trending, new releases, "because you watched X" rows | `HeroCarousel`, `MediaRow`, `MediaCard` |
| `/search` | Unified indexer search with filters | `SearchBar`, `FilterSidebar`, `ResultsTable`, `ResultRow` |
| `/library` | Owned/downloaded content grid with filters | `LibraryToolbar`, `MediaGrid`, `FilterSidebar`, `EmptyState` |
| `/library/:id` | Item detail: metadata, cast, seasons/episodes, actions | `BackdropHero`, `CastCarousel`, `SeasonAccordion`, `TrailerEmbed`, `ActionBar` |
| `/player/:id` | Playback screen | `VideoPlayer` (hls.js wrapper), `SubtitleMenu`, `BufferHealthBadge`, `NextEpisodeToast` |
| `/downloads` | Active torrent/transcode job queue | `JobList`, `JobRow` (progress bar, pause/cancel), live via WebSocket |
| `/settings` | Indexers, download client, metadata API keys, users, plugins | `IndexerSettings`, `DownloadClientSettings`, `MetadataKeys`, `UserManagement`, `PluginManager` |

### 5.2 Backend Services (Fastify plugins / DI-registered classes)

| Service | Responsibility |
|---|---|
| `AuthService` | Session issuing/validation, password hashing (argon2), optional TOTP 2FA, OAuth hand-off |
| `IndexerService` | Loads configured indexer adapters (Jackett/Prowlarr/Torznab-generic), fans a query out to all of them in parallel, normalizes + merges + dedupes results, applies filters (quality/size/seeders) |
| `SearchCacheService` | Redis-backed cache of recent search result sets (TTL ~10 min) to avoid hammering indexers on filter changes |
| `TorrentService` | Adapter-based abstraction over qBittorrent/Transmission (add magnet/torrent, poll status, set priority, pause/remove) and the WebTorrent preview engine |
| `StreamingService` | Serves byte-range requests for in-library files; for unsupported codecs, hands off to the transcode worker and serves the resulting HLS playlist/segments |
| `MetadataService` | Adapter-based lookup + local Postgres cache for TMDB/TVDB/AniList/fanart.tv; resolves ambiguous matches (title/year heuristics + optional user confirmation) |
| `SubtitleService` | OpenSubtitles search/download, converts SRT→VTT, aligns to selected audio track offset |
| `LibraryService` | Moves/hardlinks completed downloads into the canonical folder structure, triggers metadata enrichment jobs, manages file renaming templates |
| `DiscoveryService` | Aggregates TMDB/AniList "trending" endpoints, blends with a lightweight recommendation pass (§10) |
| `TrackingService` | Favorites, watch history, per-episode watched state, "continue watching" resume positions |
| `NotificationService` | Polls followed shows for new episodes (via TVDB/TMDB calendars), pushes in-app + optional webhook (Discord/ntfy) notifications |
| `PluginManager` | Discovers, validates, and sandboxes third-party adapters dropped into `/plugins` (§11) |

### 5.3 Data Models (conceptual — full DDL in §6)

`User`, `Session`, `IndexerConfig`, `DownloadClientConfig`, `SearchResultCache`, `LibraryItem` (movie or show), `Season`, `Episode`, `MediaFile`, `DownloadJob`, `WatchProgress`, `Favorite`, `SubtitleTrack`, `Plugin`, `NotificationRule`.

---

## 6. Database Schema

Prisma schema (targets Postgres; SQLite mode swaps the `datasource` provider and drops `@db.` native-type annotations). This is the MVP schema — trimmed of some v2 fields for clarity, full version lives in `apps/api/prisma/schema.prisma`.

```prisma
// apps/api/prisma/schema.prisma

datasource db {
  provider = "postgresql" // or "sqlite" for lite-mode deployments
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

enum Role {
  ADMIN
  MEMBER
}

enum MediaType {
  MOVIE
  TV
  ANIME
}

enum DownloadStatus {
  QUEUED
  DOWNLOADING
  SEEDING
  ORGANIZING
  COMPLETE
  FAILED
  PAUSED
}

model User {
  id            String    @id @default(cuid())
  username      String    @unique
  passwordHash  String
  role          Role      @default(MEMBER)
  totpSecret    String?
  createdAt     DateTime  @default(now())
  sessions      Session[]
  favorites     Favorite[]
  watchProgress WatchProgress[]
  downloadJobs  DownloadJob[]
}

model Session {
  id        String   @id
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  expiresAt DateTime
}

model IndexerConfig {
  id          String   @id @default(cuid())
  name        String
  type        String   // "jackett" | "prowlarr" | "torznab-generic" | plugin id
  baseUrl     String
  apiKeyEnc   String   // encrypted at rest (libsodium secretbox)
  enabled     Boolean  @default(true)
  priority    Int      @default(0)
  createdAt   DateTime @default(now())
}

model DownloadClientConfig {
  id        String  @id @default(cuid())
  type      String  // "qbittorrent" | "transmission"
  baseUrl   String
  usernameEnc String?
  passwordEnc String?
  isDefault Boolean @default(true)
}

model LibraryItem {
  id            String    @id @default(cuid())
  type          MediaType
  title         String
  originalTitle String?
  year          Int?
  overview      String?
  posterUrl     String?
  backdropUrl   String?
  tmdbId        Int?
  tvdbId        Int?
  anilistId     Int?
  imdbRating    Float?
  rtRating      Int?
  genres        String[]  // Postgres text[]; JSON string in SQLite mode
  runtimeMins   Int?
  addedAt       DateTime  @default(now())
  seasons       Season[]
  files         MediaFile[]
  favorites     Favorite[]
  watchProgress WatchProgress[]

  @@index([type])
  @@index([title])
}

model Season {
  id            String      @id @default(cuid())
  libraryItemId String
  libraryItem   LibraryItem @relation(fields: [libraryItemId], references: [id], onDelete: Cascade)
  seasonNumber  Int
  episodes      Episode[]

  @@unique([libraryItemId, seasonNumber])
}

model Episode {
  id            String   @id @default(cuid())
  seasonId      String
  season        Season   @relation(fields: [seasonId], references: [id], onDelete: Cascade)
  episodeNumber Int
  title         String?
  overview      String?
  airDate       DateTime?
  stillUrl      String?
  file          MediaFile?
  watchProgress WatchProgress[]

  @@unique([seasonId, episodeNumber])
}

model MediaFile {
  id            String       @id @default(cuid())
  libraryItemId String?
  libraryItem   LibraryItem? @relation(fields: [libraryItemId], references: [id], onDelete: Cascade)
  episodeId     String?      @unique
  episode       Episode?     @relation(fields: [episodeId], references: [id], onDelete: Cascade)
  path          String       // absolute path on the media volume
  sizeBytes     BigInt
  container     String       // mkv, mp4, ...
  videoCodec    String?
  audioCodec    String?
  resolution    String?      // "1080p", "2160p"
  subtitles     SubtitleTrack[]
  downloadJob   DownloadJob?
}

model SubtitleTrack {
  id          String    @id @default(cuid())
  mediaFileId String
  mediaFile   MediaFile @relation(fields: [mediaFileId], references: [id], onDelete: Cascade)
  language    String
  path        String
  source      String    // "opensubtitles" | "embedded" | "manual"
}

model DownloadJob {
  id            String         @id @default(cuid())
  userId        String
  user          User           @relation(fields: [userId], references: [id])
  mediaFileId   String?        @unique
  mediaFile     MediaFile?     @relation(fields: [mediaFileId], references: [id])
  source        String         // magnet URI or torrent file reference
  indexerName   String?
  status        DownloadStatus @default(QUEUED)
  progress      Float          @default(0)
  downloadSpeed Int?           // bytes/sec, live-updated
  eta           Int?           // seconds
  clientJobId   String?        // id in qBittorrent/Transmission
  createdAt     DateTime       @default(now())
  updatedAt     DateTime       @updatedAt
}

model WatchProgress {
  id            String       @id @default(cuid())
  userId        String
  user          User         @relation(fields: [userId], references: [id], onDelete: Cascade)
  libraryItemId String?
  libraryItem   LibraryItem? @relation(fields: [libraryItemId], references: [id], onDelete: Cascade)
  episodeId     String?
  episode       Episode?     @relation(fields: [episodeId], references: [id], onDelete: Cascade)
  positionSecs  Int          @default(0)
  durationSecs  Int?
  watched       Boolean      @default(false)
  updatedAt     DateTime     @updatedAt

  @@unique([userId, episodeId])
  @@unique([userId, libraryItemId])
}

model Favorite {
  id            String      @id @default(cuid())
  userId        String
  user          User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  libraryItemId String
  libraryItem   LibraryItem @relation(fields: [libraryItemId], references: [id], onDelete: Cascade)
  createdAt     DateTime    @default(now())

  @@unique([userId, libraryItemId])
}

model NotificationRule {
  id            String   @id @default(cuid())
  userId        String
  libraryItemId String   // "follow this show for new episodes"
  channel       String   // "in-app" | "webhook"
  webhookUrl    String?
  createdAt     DateTime @default(now())
}

model Plugin {
  id         String   @id @default(cuid())
  name       String
  kind       String   // "indexer" | "metadata" | "notification"
  version    String
  enabled    Boolean  @default(false)
  manifest   Json
  installedAt DateTime @default(now())
}
```

**Entity relationship summary:**

```mermaid
erDiagram
    USER ||--o{ SESSION : has
    USER ||--o{ FAVORITE : marks
    USER ||--o{ WATCH_PROGRESS : tracks
    USER ||--o{ DOWNLOAD_JOB : requests
    LIBRARY_ITEM ||--o{ SEASON : contains
    SEASON ||--o{ EPISODE : contains
    LIBRARY_ITEM ||--o{ MEDIA_FILE : "has (movies)"
    EPISODE ||--o| MEDIA_FILE : "has (episodes)"
    MEDIA_FILE ||--o{ SUBTITLE_TRACK : includes
    MEDIA_FILE ||--o| DOWNLOAD_JOB : "produced by"
    LIBRARY_ITEM ||--o{ FAVORITE : "favorited as"
    LIBRARY_ITEM ||--o{ WATCH_PROGRESS : "progress on"
    EPISODE ||--o{ WATCH_PROGRESS : "progress on"
```

**Notable schema decisions:**

- `MediaFile` can belong to either a `LibraryItem` directly (movies) or an `Episode` (TV/anime) — this avoids forcing a fake "season 0" wrapper around single-file movies.
- API keys and download-client credentials are stored **encrypted** (`*Enc` fields, libsodium `secretbox` with a key from `HIVELIVE_MASTER_KEY` env var), never in plaintext, even in a local SQLite file that might get backed up somewhere less trusted.
- `WatchProgress` has two mutually-exclusive optional foreign keys (`libraryItemId` for movies, `episodeId` for TV) rather than a polymorphic table, which keeps queries simple at the cost of two nullable columns — a fine trade at this scale.

---

## 7. API Surface (REST)

All routes are versioned under `/api/v1`, JSON in/out, JSON-schema validated by Fastify, and session-cookie authenticated unless noted.

```
Auth
  POST   /api/v1/auth/setup            first-run: create admin account
  POST   /api/v1/auth/login
  POST   /api/v1/auth/logout
  GET    /api/v1/auth/me

Search
  GET    /api/v1/search?q=&type=&quality=&minSeeders=&maxSizeGB=&sort=
  GET    /api/v1/search/indexers/status     health/latency per configured indexer

Library
  GET    /api/v1/library?type=&genre=&status=&sort=&page=
  GET    /api/v1/library/:id
  POST   /api/v1/library                     add from a search result (creates DownloadJob)
  DELETE /api/v1/library/:id
  POST   /api/v1/library/:id/rescan-metadata
  PATCH  /api/v1/library/:id/metadata         manual metadata override/fix

Downloads (jobs)
  GET    /api/v1/downloads                   active + recent jobs
  POST   /api/v1/downloads/:id/pause
  POST   /api/v1/downloads/:id/resume
  DELETE /api/v1/downloads/:id
  WS     /socket.io  → "download:progress", "transcode:progress", "job:complete", "notify:new-episode"

Streaming
  GET    /api/v1/stream/:mediaFileId          byte-range file streaming (already-downloaded)
  POST   /api/v1/stream/preview               start a WebTorrent preview session from a magnet
  GET    /api/v1/stream/preview/:sessionId/playlist.m3u8   HLS playlist for transcoded/preview content
  GET    /api/v1/stream/:mediaFileId/subtitles/:trackId

Tracking
  POST   /api/v1/watch/:episodeOrItemId/progress   { positionSecs, durationSecs }
  POST   /api/v1/favorites/:libraryItemId
  DELETE /api/v1/favorites/:libraryItemId
  GET    /api/v1/watch/continue-watching

Discover
  GET    /api/v1/discover/trending?type=
  GET    /api/v1/discover/recommended        personalized rows (§10)

Settings
  GET/POST/DELETE /api/v1/settings/indexers
  GET/POST         /api/v1/settings/download-client
  GET/POST         /api/v1/settings/metadata-keys
  GET/POST/DELETE   /api/v1/settings/users        (admin only)
  GET/POST/DELETE   /api/v1/settings/plugins
```

Design notes: search and streaming endpoints return quickly with a **job/session handle** rather than blocking — the client always subscribes to the WebSocket channel for progress rather than polling, which keeps the API server's event loop free under load from multiple concurrent downloads.

---

## 8. Torrent, Streaming & Transcoding Pipeline

HiveLive supports two distinct playback paths, and the UI is explicit with the user about which one is happening:

- **Library playback** — the file is already fully downloaded and organized; streaming is a simple HTTP range-request server. Cheapest, most reliable path — this is what most viewing should use once a library matures.
- **Instant preview playback** — the user wants to watch something *right now* without committing to a full library download. HiveLive spins up a sequential-download WebTorrent session, buffers a threshold, and streams progressively; the user can later "keep" the item, which hands the same magnet off to qBittorrent for proper managed downloading/seeding.

### 8.1 Instant preview sequence

```mermaid
sequenceDiagram
    participant U as User (Browser)
    participant API as API Server
    participant WT as WebTorrent Engine (Worker)
    participant FF as FFmpeg (on-demand)
    participant SUB as Subtitle Service

    U->>API: POST /stream/preview { magnet }
    API->>WT: create session, add torrent (sequential=true)
    WT-->>API: sessionId
    API-->>U: 202 { sessionId } + subscribe WS "transcode:progress"
    par Fetch subtitles in parallel
        API->>SUB: search OpenSubtitles (title/hash)
        SUB-->>API: best match track
    and Buffer + probe stream
        WT->>WT: prioritize first N pieces (buffer threshold, e.g. 15s of playback)
        WT-->>API: buffered, probe codec via ffprobe
    end
    alt Codec is browser-native (H.264/AAC in fragmented MP4)
        API-->>U: GET /stream/preview/:id → direct range-request passthrough
    else Codec needs remux/transcode (HEVC, non-fragmented MKV, DTS audio)
        API->>FF: spawn ffmpeg -i <partial file/pipe> -c:v libx264 -c:a aac -hls_flags append+delete_segments ...
        FF-->>API: emits .m3u8 + .ts/.m4s segments as pieces arrive
        API-->>U: GET /stream/preview/:id/playlist.m3u8 (hls.js)
    end
    U->>API: (optional) "Add to library"
    API->>WT: stop preview session
    API->>API: create DownloadJob → hand magnet to qBittorrent adapter
```

### 8.2 Library download → organize sequence

```mermaid
sequenceDiagram
    participant U as User
    participant API as API Server
    participant QB as qBittorrent
    participant Q as BullMQ Queue
    participant W as Worker
    participant MD as Metadata Service
    participant FS as Filesystem

    U->>API: POST /library { searchResultId }
    API->>QB: add torrent (magnet/torrent file)
    QB-->>API: clientJobId
    API->>API: create DownloadJob (status=DOWNLOADING)
    API-->>U: 202 + WS subscription
    loop poll every 2s
        API->>QB: get torrent status
        QB-->>API: progress %, speed, eta
        API-->>U: WS "download:progress"
    end
    QB-->>API: status = completed
    API->>Q: enqueue "organize-library" job
    Q->>W: process organize-library
    W->>FS: hardlink/move file into canonical path (Movies/Title (Year)/..., TV/Show/Season 01/...)
    W->>Q: enqueue "enrich-metadata" job
    Q->>W: process enrich-metadata
    W->>MD: lookup TMDB/TVDB/AniList by parsed title+year
    MD-->>W: poster, backdrop, overview, ratings, cast
    W->>API: update LibraryItem, MediaFile rows
    API-->>U: WS "job:complete" → library entry appears enriched
```

### 8.3 Streaming server implementation notes

- **Range requests are non-negotiable.** Every streaming endpoint must honor `Range` headers correctly (206 Partial Content, `Content-Range`, `Accept-Ranges: bytes`) or seeking/scrubbing breaks in every browser and in `hls.js`.
- **Sequential piece prioritization** (`webtorrent`'s `deselect`/`select` piece API) is what makes preview streaming feel instant instead of waiting for a random-order download to happen to reach the needed byte range.
- **Transcode only when necessary.** Probe the source with `ffprobe` first; H.264/AAC in a fragmented-MP4-compatible container should be passed straight through. Needlessly transcoding H.264 content wastes CPU that self-hosted boxes (especially NAS units) often don't have to spare.
- **Hardware acceleration** should be wired in as an optional FFmpeg flag set (`-hwaccel qsv`/`nvenc`/`vaapi`) detected at container startup, with software `libx264` as the guaranteed-compatible fallback.
- **HLS segment cleanup** (`hls_flags delete_segments`) keeps disk usage bounded during long preview sessions.

---

## 9. Metadata Enrichment Pipeline

1. **Parse** the release filename/torrent title with a library like `parse-torrent-title` to extract candidate title, year, season/episode, resolution, and release group — this is the same parsing problem Sonarr/Radarr solve and there's no need to reinvent the regex set.
2. **Match** against TMDB (movies/TV) or AniList (anime, detected via genre/tag heuristics or an explicit "Anime" toggle at add-time) using title+year fuzzy search; if confidence is below a threshold, surface a **disambiguation prompt** in the UI ("Did you mean...") rather than silently guessing wrong.
3. **Enrich** with a merged record: TMDB for poster/backdrop/overview/cast, TVDB as fallback for episode-level air dates when TMDB's TV data is thin, fanart.tv for higher-resolution artwork, and OMDb (optional key) for IMDb/Rotten Tomatoes ratings.
4. **Cache** every external lookup in Postgres (`LibraryItem` fields) so repeat views never re-hit external APIs, and cache raw provider responses in Redis with a multi-day TTL to survive a metadata-service restart without burning rate limits.
5. **Refresh** on a scheduled BullMQ repeatable job (e.g., weekly) only for items still airing (to catch new episode metadata) — completed/ended shows and movies are effectively immutable and skip re-fetching.

Rate-limit handling: each metadata adapter implements a shared `RateLimitedClient` wrapper (token bucket) tuned to that provider's documented limits, with requests queued rather than dropped so a burst of new library adds doesn't trigger 429s.

---

## 10. Discovery & Recommendation Engine

MVP discovery is **not** a machine-learning system — it's a transparent, explainable blend that a solo developer can ship and a user can understand:

- **Trending rows**: pass-through of TMDB `/trending` and AniList trending queries, cached hourly.
- **"Because you watched X"**: for each of the user's 5 most recent completed watches, pull that title's TMDB "recommendations" endpoint and interleave results, de-duplicated against the existing library.
- **Genre affinity**: tally genre tags across the user's favorites + watched-and-rated-highly items; boost trending/new-release items that share top genres when ordering the "New Releases" row.
- **New releases followed**: items matching genres the user has explicitly starred in Settings.

This whole engine is a single `DiscoveryService.getRecommendedRows(userId)` function composing a few weighted lists — intentionally simple, and structured so a v2 collaborative-filtering model (see roadmap) can slot in behind the same interface without a frontend change.

---

## 11. Plugin / Extensibility System

Three plugin kinds, each implementing a small TypeScript interface shipped in `packages/shared/plugin-types.ts`:

```typescript
// packages/shared/plugin-types.ts

export interface IndexerPlugin {
  id: string;
  displayName: string;
  search(query: SearchQuery, config: Record<string, string>): Promise<TorrentResult[]>;
  testConnection(config: Record<string, string>): Promise<boolean>;
}

export interface MetadataPlugin {
  id: string;
  displayName: string;
  supports: MediaType[];
  lookup(query: { title: string; year?: number }): Promise<MetadataMatch[]>;
  getDetails(externalId: string): Promise<MediaMetadata>;
}

export interface NotificationPlugin {
  id: string;
  displayName: string;
  send(event: NotificationEvent, config: Record<string, string>): Promise<void>;
}
```

**Loading & sandboxing:**

- Plugins are dropped into `/plugins/<plugin-id>/` with a `manifest.json` (id, kind, version, entry point, declared permissions) and a compiled JS entry.
- `PluginManager` loads each plugin's entry point inside a Node `worker_threads` worker (not the main event loop) with **no filesystem or network access by default** — network access to the plugin's declared `allowedHosts` is granted via a proxied `fetch` passed into the worker context, not raw `node:http`.
- A plugin that throws, hangs (enforced timeout), or attempts to access an undeclared host is disabled automatically and surfaced in `/settings` with the error.
- The built-in Jackett/Prowlarr/TMDB/AniList/OpenSubtitles adapters are written against these exact same interfaces and live in `packages/*-adapters` — "built-in" and "third-party plugin" are the same code path, which keeps the interface honest instead of accreting special cases only the built-ins get.

This sandboxing model is deliberately conservative for an MVP: worker-thread isolation plus a permission-scoped fetch proxy is far simpler to implement and audit than a full VM/container-per-plugin sandbox, while still preventing a careless or malicious plugin from touching the filesystem or arbitrary network hosts.

---

## 12. Security, Privacy & Auth

- **Authentication**: local username/password with `argon2id` hashing, server-side sessions stored in Redis (not JWT — a self-hosted single app benefits from instantly-revocable sessions over stateless tokens), `HttpOnly` + `Secure` + `SameSite=Lax` cookies. Optional TOTP-based 2FA for the admin account. Optional hand-off to an existing reverse-proxy identity layer (Authelia/Authentik) for households that already run one — HiveLive trusts an auth header from a configured trusted proxy in that mode.
- **Authorization**: two roles (`ADMIN`, `MEMBER`) at MVP. Admin manages indexers, download clients, API keys, and users. Members get search/library/playback/tracking. Per-library-item content restrictions are a plausible v2 (parental controls) but out of MVP scope.
- **API key storage**: every third-party credential (indexer API keys, TMDB/TVDB keys, download-client passwords) is encrypted at rest with `libsodium` `secretbox` using a key derived from `HIVELIVE_MASTER_KEY` (a 32-byte secret generated at first run and required to be provided via environment/Docker secret in production — never committed, never logged).
- **Rate limiting**: `@fastify/rate-limit` on all mutating endpoints and especially on `/auth/login` (exponential backoff after repeated failures) to blunt credential-stuffing against internet-exposed instances.
- **Network exposure guidance**: HiveLive should default to binding `localhost`/internal Docker network only; exposing it to the public internet is the user's explicit choice, and the docs should push hard toward a VPN (WireGuard/Tailscale) or reverse-proxy-with-auth pattern over raw port-forwarding.
- **No telemetry, ever.** No analytics SDKs, no "phone home" version checks that leak IPs beyond a simple, clearly-documented, opt-in GitHub-releases version check. This should be a literal `grep`-able guarantee in the codebase, not just a doc claim — no `posthog`, `segment`, `sentry` (unless self-hosted and opt-in), or similar dependency in `package.json`.
- **Content Security Policy** on the frontend to restrict script/media sources, since the app renders external poster/backdrop images and embeds trailer iframes.
- **Secrets never reach the frontend.** Indexer/API keys stay server-side; the frontend only ever sees a friendly name + connection status, never the key itself, even in the settings UI (write-only fields).

---

## 13. Deployment (Docker Compose / NAS)

```yaml
# docker/docker-compose.yml
version: "3.9"

services:
  web:
    build:
      context: ..
      dockerfile: docker/Dockerfile.web
    restart: unless-stopped
    depends_on: [api]

  api:
    build:
      context: ..
      dockerfile: docker/Dockerfile.api
    restart: unless-stopped
    environment:
      DATABASE_URL: postgresql://hivelive:${POSTGRES_PASSWORD}@postgres:5432/hivelive
      REDIS_URL: redis://redis:6379
      HIVELIVE_MASTER_KEY: ${HIVELIVE_MASTER_KEY}
      QBITTORRENT_URL: ${QBITTORRENT_URL}
      TMDB_API_KEY: ${TMDB_API_KEY}
    volumes:
      - media:/media          # NAS/host mount for the organized library
      - downloads:/downloads  # staging area, shared with qBittorrent container/host
    depends_on: [postgres, redis]
    ports:
      - "3000:3000"

  worker:
    build:
      context: ..
      dockerfile: docker/Dockerfile.worker
    restart: unless-stopped
    environment:
      DATABASE_URL: postgresql://hivelive:${POSTGRES_PASSWORD}@postgres:5432/hivelive
      REDIS_URL: redis://redis:6379
    volumes:
      - media:/media
      - downloads:/downloads
    depends_on: [postgres, redis]
    deploy:
      resources:
        limits: { cpus: "2.0", memory: 2G }   # transcoding is the heavy hitter here

  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: hivelive
      POSTGRES_USER: hivelive
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - pgdata:/var/lib/postgresql/data

  redis:
    image: redis:7-alpine
    restart: unless-stopped
    volumes:
      - redisdata:/data

  reverse-proxy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile
      - caddy_data:/data

volumes:
  pgdata:
  redisdata:
  media:
  downloads:
  caddy_data:
```

**Deployment variants:**

- **"Full" mode** (above): Postgres + Redis + separate worker container. Recommended for anything beyond a Raspberry Pi.
- **"Lite" mode**: single container running API + worker in-process, SQLite instead of Postgres, and an in-memory queue instead of Redis/BullMQ (behind the same queue interface, so this is a config swap, not a code fork) — aimed at low-power NAS/ARM boards.
- **NAS considerations**: Synology/Unraid/TrueNAS all support Compose natively or via a community-apps layer; the main NAS-specific requirement is that `media`/`downloads` volumes map to the NAS's actual storage pool (not the container's internal disk) and that file permissions (PUID/PGID env vars, matching the `linuxserver.io` convention) are respected so files are readable/writable by the NAS's existing user.
- **Health checks & backups**: Postgres volume should be included in whatever backup routine the NAS already runs; the app itself ships a `pg_dump`-based scheduled backup job as a documented optional add-on, not a hard dependency.

---

## 14. Implementation Roadmap

Phased so each milestone is independently demoable and nothing later blocks something earlier from being genuinely useful.

**Phase 0 — Foundations (1–2 weeks)**
Monorepo scaffold, Prisma schema + migrations, Fastify server skeleton with auth (local login, first-run setup), Docker Compose skeleton (Postgres, Redis, API, web), CI (lint/typecheck/test on PR).

**Phase 1 — Core Loop MVP (3–4 weeks)** — *the app is minimally useful after this phase*
- Indexer integration via Jackett/Torznab (`IndexerService`, search endpoint, results caching).
- Search page UI with filters (quality/type/seeders/size) and sorting.
- qBittorrent adapter (`TorrentService`): add torrent from a search result, poll status.
- `/downloads` page with live WebSocket progress.
- `organize-library` worker job: move/hardlink into canonical folder structure.
- Library page (grid, basic filters) + item detail page showing raw filename metadata (no enrichment yet).
- Direct file streaming (`StreamingService` range requests) + basic HTML5 `<video>` player for already-downloaded, browser-native files.

**Phase 2 — Metadata & Discovery (2–3 weeks)**
- TMDB/TVDB/AniList adapters, `MetadataService`, enrichment worker job wired into the organize pipeline.
- Disambiguation UI for low-confidence matches.
- Posters/backdrops/cast/ratings on library and detail pages.
- Discover page: trending rows (TMDB/AniList pass-through).
- OpenSubtitles integration + subtitle track selector in the player.

**Phase 3 — Real Streaming Experience (3 weeks)**
- WebTorrent server-side preview engine with sequential piece prioritization.
- FFmpeg probe + on-demand HLS transcode path, `hls.js` integration in the player.
- "Add to library" hand-off from an active preview session to qBittorrent.
- Buffer-health UI, quality/subtitle menu polish.

**Phase 4 — Tracking & Personalization (2 weeks)**
- Watch progress (resume position), "Continue Watching" row, mark watched/unwatched.
- Favorites.
- Episode tracking + "new episode available" scheduled job + in-app notifications.
- `DiscoveryService` recommendation blending (§10).

**Phase 5 — Extensibility & Polish (2–3 weeks)**
- Plugin system (`PluginManager`, worker-thread sandboxing, settings UI for install/enable/disable).
- Transmission adapter as a second `TorrentService` implementation (validates the adapter interface is genuinely pluggable).
- Hardware-accelerated transcode flags.
- NAS-focused docs (PUID/PGID, volume mapping, Unraid/Synology-specific notes), "lite mode" (SQLite + in-process worker) packaging.

**Phase 6 — Hardening (ongoing)**
- Rate limiting tuning, security review pass, dependency audit.
- Load-testing the worker pool under multiple concurrent transcodes.
- E2E test suite (Playwright) covering the search → download → organize → watch happy path.
- Accessibility pass on the frontend (keyboard nav, ARIA on custom player controls).

**v2 candidates (explicitly out of MVP scope):** GraphQL API if frontend data-shaping outgrows REST, collaborative-filtering recommendations, multi-profile "who's watching" like Plex Home Users, mobile native apps (PWA covers this reasonably well first), parental controls/content restrictions per user.

---

## 15. Challenges & Solutions

| Challenge | Why it's hard | Mitigation |
|---|---|---|
| **Legal exposure of torrent functionality** | Torrenting itself is a neutral protocol, but what a user points it at determines legality, and laws vary by jurisdiction. | HiveLive ships with **zero pre-configured indexers** — the user adds their own (Torznab, Jackett/Prowlarr, or plugins they install), exactly as with Sonarr/Radarr. First-run flow includes an explicit acknowledgment screen. No built-in adapter targets a specific piracy site; only the neutral Torznab protocol. The HiveLive project never hosts or redistributes content — each install downloads and seeds only for its own user, through its built-in client or the user's own qBittorrent/Transmission. See §18. |
| **Bandwidth saturation** | A household's upstream/downstream can be wrecked by simultaneous downloads + seeding + in-progress transcodes. | Global speed caps surfaced in Settings (passed through to qBittorrent's own limiter), a configurable max-concurrent-downloads setting, and scheduling (e.g., "only seed 2am–7am") using qBittorrent's built-in scheduler via its API. |
| **Storage duplication** | Naively copying files from a download directory into an organized library directory doubles disk usage. | Use **hardlinks** (same filesystem) when moving into the library structure — zero extra space, and qBittorrent can keep seeding the original path while the "library" path is just another inode pointing at the same data. Fall back to move/copy with a warning when the download and media volumes are genuinely different filesystems. |
| **Transcoding CPU cost on weak hardware** | NAS boxes and Raspberry Pi-class devices choke on software H.264/HEVC transcoding of 4K content. | Probe-first, transcode-only-when-needed (§8.3); hardware acceleration flags (QuickSync/NVENC/VAAPI) with software fallback; explicit "this device may not support smooth playback of this file" warning in the UI rather than silently buffering forever. |
| **Indexer reliability / rate limits / downtime** | Individual indexers go down or throttle aggressively; a slow one shouldn't slow the whole search. | Parallel fan-out with a per-indexer timeout (e.g., 8s), a circuit breaker that temporarily deprioritizes an indexer after repeated failures, and a status panel (`/search/indexers/status`) so the user can see what's degraded. |
| **Cross-device syncing (resume position, "continue watching")** | Users switch between TV, laptop, phone mid-episode. | Watch progress lives server-side in Postgres (`WatchProgress`), pushed via WebSocket to any open session on save (every ~10s during playback + on pause/unload), so resuming on a different device is just reading the same row — no client-side sync protocol needed since there's a single source of truth. |
| **Ambiguous title matching during metadata enrichment** | "The Office" alone is ambiguous (US/UK), release-group filenames are noisy. | Confidence-scored fuzzy match (title + year + file structure hints like S01E01 presence implying "TV"); anything below threshold surfaces a disambiguation picker instead of auto-selecting the top hit. |
| **Subtitle sync drift** | Downloaded subtitle files don't always line up with the specific release's frame rate/cuts. | OpenSubtitles hash-based matching (matches the exact release, not just the title) as the primary strategy, with a manual offset-adjustment slider in the player as a fallback for the cases hash-matching misses. |
| **Partial/corrupt downloads breaking the library view** | A failed or removed torrent shouldn't leave a broken "ghost" library entry. | `DownloadJob.status` drives library visibility — items only appear as "available" once `organize-library` confirms the file landed on disk; failed jobs surface in `/downloads` with a retry/remove action, never silently in the library grid. |
| **Multi-user households wanting different libraries/permissions** | Not everyone in a house wants the same content visible or the same admin powers. | MVP ships a simple two-role model (§12); the schema's `User`-scoped `Favorite`/`WatchProgress` tables mean per-user personalization already works even before per-user content restrictions (a documented v2 item) land. |

---

## 16. UI/UX Wireframes (Text Description)

### Search page
Left rail: collapsible **filter sidebar** — Type (Movie/TV/Anime pill toggle), Quality checkboxes (480p/720p/1080p/4K), Min Seeders slider, Size range slider, Sort dropdown (Seeders / Size / Date / Relevance). Top: a single prominent search bar with recent-searches dropdown. Main area: a dense **results table** — columns for Title (with a small quality/type badge), Indexer (badge), Size, Seeders/Leechers (color-coded: green for healthy swarm, gray for weak), Age, and two right-aligned actions per row: a primary **"Stream Now"** button (ghost play icon) and a secondary **"Add to Library"** button. Rows for results already in the library show a subtle "Already in Library" chip instead of the action buttons. Empty/no-indexer states walk the user to Settings.

### Library page
Top toolbar: grid/list view toggle, the same filter sidebar pattern as Search but scoped to owned metadata (Genre multi-select populated from actual library contents, Status: Watched/Unwatched/In Progress, Rating slider), and a sort control (Recently Added / Title / Rating / Release Year). Main area: a responsive **poster grid** (2 columns mobile → 6+ columns desktop), each card showing the poster, a small progress bar overlay for in-progress items, a "NEW EPISODE" ribbon for followed shows with unwatched episodes, and hover-reveal quick actions (play, favorite star, remove). An empty state for a fresh install nudges toward `/search`.

### Item detail page (`/library/:id`)
Full-bleed **backdrop hero** image with a gradient scrim, poster thumbnail, title/year/runtime/rating badges (IMDb, RT, and internal), and a primary action bar (Play / Play Next Episode, Favorite toggle, Rescan Metadata, Remove). Below the hero: a short overview paragraph, a horizontally-scrolling **cast carousel** (headshot + character name), and an embedded trailer (YouTube iframe via TMDB's video endpoint, CSP-scoped). For TV/anime: a **season accordion** — each season expands into an episode list with still image, title, air date, runtime, a watched checkbox, and a per-episode play button; the current "next up" episode is visually highlighted and auto-expanded.

### Player page
Full-viewport video element with custom (not native) controls for consistent cross-browser/HLS behavior: scrub bar with **buffered-range shading**, play/pause, volume, playback speed, a subtitle-track dropdown (populated from `SubtitleTrack` rows plus an embedded-tracks section), a quality/source selector when multiple resolutions exist, and a fullscreen toggle. When in **preview-streaming mode**, a small non-intrusive badge reads "Streaming • buffering ahead" with a thin progress indicator distinct from playback progress, so users understand why scrubbing far ahead might momentarily stall. On TV content, an end-of-episode **"Next Episode in 10s"** toast with cancel, matching the pattern viewers already expect from mainstream streaming apps.

### Discover page
A large **hero carousel** (3–5 rotating trending titles with backdrop + short blurb + "View Details" CTA), followed by stacked horizontally-scrolling **media rows**: "Trending Now," "New Releases," "Because You Watched《Title》," and genre-affinity rows — each row a simple left/right-arrow-scrollable strip of poster cards matching the Library grid's card component for visual consistency.

---

## 17. Key Code Snippets

### 17.1 Indexer adapter interface + Jackett implementation

```typescript
// packages/indexer-adapters/src/jackett.ts
import type { IndexerPlugin, SearchQuery, TorrentResult } from "@hivelive/shared";
import { parseTorznabXml } from "./torznab-parser";

export class JackettAdapter implements IndexerPlugin {
  id = "jackett";
  displayName = "Jackett";

  async search(query: SearchQuery, config: { baseUrl: string; apiKey: string }): Promise<TorrentResult[]> {
    const url = new URL(`${config.baseUrl}/api/v2.0/indexers/all/results/torznab/api`);
    url.searchParams.set("apikey", config.apiKey);
    url.searchParams.set("t", query.type === "TV" ? "tvsearch" : "movie");
    url.searchParams.set("q", query.text);

    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Jackett responded ${res.status}`);
    const xml = await res.text();

    return parseTorznabXml(xml).map((item) => ({
      title: item.title,
      magnetUri: item.magnetUri,
      sizeBytes: item.size,
      seeders: item.seeders,
      leechers: item.peers - item.seeders,
      indexerName: item.jackettIndexer ?? "Jackett",
      publishedAt: item.pubDate,
    }));
  }

  async testConnection(config: { baseUrl: string; apiKey: string }): Promise<boolean> {
    const res = await fetch(`${config.baseUrl}/api/v2.0/server/config?apikey=${config.apiKey}`);
    return res.ok;
  }
}
```

### 17.2 Search aggregation service (parallel fan-out + circuit breaker)

```typescript
// apps/api/src/services/indexer-service.ts
import PQueue from "p-queue";

export class IndexerService {
  constructor(
    private adapters: Map<string, { plugin: IndexerPlugin; config: Record<string, string> }>,
    private breaker: CircuitBreakerRegistry,
    private cache: SearchCacheService,
  ) {}

  async search(query: SearchQuery): Promise<TorrentResult[]> {
    const cached = await this.cache.get(query);
    if (cached) return cached;

    const settled = await Promise.allSettled(
      [...this.adapters.entries()]
        .filter(([id]) => this.breaker.isHealthy(id))
        .map(async ([id, { plugin, config }]) => {
          const results = await plugin.search(query, config);
          this.breaker.recordSuccess(id);
          return results;
        }),
    );

    const merged = settled.flatMap((r, i) => {
      if (r.status === "rejected") {
        const [id] = [...this.adapters.keys()][i];
        this.breaker.recordFailure(id);
        return [];
      }
      return r.value;
    });

    const filtered = applyFilters(dedupeByInfoHash(merged), query);
    await this.cache.set(query, filtered, { ttlSeconds: 600 });
    return filtered;
  }
}
```

### 17.3 Streaming route with range-request support

```typescript
// apps/api/src/routes/stream.ts
import { createReadStream, statSync } from "node:fs";

fastify.get("/api/v1/stream/:mediaFileId", async (req, reply) => {
  const file = await mediaFileService.findByIdOrThrow(req.params.mediaFileId);
  const { size } = statSync(file.path);
  const range = req.headers.range;

  if (!range) {
    reply.header("Content-Length", size).header("Content-Type", mimeFor(file.container));
    return reply.send(createReadStream(file.path));
  }

  const [startStr, endStr] = range.replace(/bytes=/, "").split("-");
  const start = parseInt(startStr, 10);
  const end = endStr ? parseInt(endStr, 10) : size - 1;

  reply
    .code(206)
    .header("Content-Range", `bytes ${start}-${end}/${size}`)
    .header("Accept-Ranges", "bytes")
    .header("Content-Length", end - start + 1)
    .header("Content-Type", mimeFor(file.container));

  return reply.send(createReadStream(file.path, { start, end }));
});
```

### 17.4 BullMQ organize-library worker

```typescript
// apps/worker/src/processors/organize-library.ts
import { Worker } from "bullmq";
import { hardlinkOrCopy } from "../lib/fs-utils";
import { buildCanonicalPath } from "../lib/naming";

export const organizeLibraryWorker = new Worker(
  "organize-library",
  async (job) => {
    const { downloadJobId } = job.data;
    const dl = await prisma.downloadJob.findUniqueOrThrow({ where: { id: downloadJobId } });

    const parsed = parseReleaseTitle(dl.source); // title, year, season/ep, resolution
    const destPath = buildCanonicalPath(parsed); // e.g. /media/TV/Show/Season 01/Show - S01E02.mkv

    await hardlinkOrCopy(dl.downloadedPath, destPath);

    const mediaFile = await prisma.mediaFile.create({
      data: { path: destPath, sizeBytes: dl.sizeBytes, container: parsed.container },
    });

    await prisma.downloadJob.update({
      where: { id: downloadJobId },
      data: { status: "ORGANIZING", mediaFileId: mediaFile.id },
    });

    await enrichMetadataQueue.add("enrich", { mediaFileId: mediaFile.id, parsed });
  },
  { connection: redisConnection, concurrency: 2 },
);
```

### 17.5 Frontend: search page data fetching

```tsx
// apps/web/src/pages/SearchPage.tsx
import { useQuery } from "@tanstack/react-query";
import { useSearchFilters } from "../stores/search-filters";
import { api } from "../lib/api";

export function SearchPage() {
  const { query, filters } = useSearchFilters();

  const { data: results, isFetching } = useQuery({
    queryKey: ["search", query, filters],
    queryFn: () => api.search({ q: query, ...filters }),
    enabled: query.length > 1,
    staleTime: 60_000,
  });

  return (
    <div className="flex gap-6">
      <FilterSidebar />
      <main className="flex-1">
        <SearchBar />
        {isFetching && <ResultsSkeleton />}
        {results && <ResultsTable results={results} />}
      </main>
    </div>
  );
}
```

### 17.6 Frontend: live download progress via Socket.IO

```tsx
// apps/web/src/hooks/useDownloadProgress.ts
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { socket } from "../lib/socket";

export function useDownloadProgress() {
  const qc = useQueryClient();

  useEffect(() => {
    const onProgress = (payload: { jobId: string; progress: number; speed: number; eta: number }) => {
      qc.setQueryData(["downloads"], (old: DownloadJob[] | undefined) =>
        old?.map((j) => (j.id === payload.jobId ? { ...j, ...payload } : j)),
      );
    };
    socket.on("download:progress", onProgress);
    return () => void socket.off("download:progress", onProgress);
  }, [qc]);
}
```

---

## 18. Legal & Ethical Use Statement

HiveLive is architected as a **content-agnostic orchestration tool**, the same category as Sonarr, Radarr, Jackett, Prowlarr, qBittorrent, and Jellyfin — all widely-used, actively-maintained open-source projects:

- It ships with **no bundled indexers, trackers, or content sources**. Every indexer is added by the user, by URL and API key, pointing at services the user chooses.
- The HiveLive project **never hosts, seeds on behalf of anyone, or redistributes** content as a service. This is a standard for what the project provides, not a limit on a user's own install: each install is the user's own BitTorrent client (built in, or their own qBittorrent/Transmission), downloading and seeding under their own control, network and storage, exactly like qBittorrent itself. (Settled in [addendum 2](blueprint-addendum-2-one-app.md#decisions).)
- The **legality of torrenting varies by jurisdiction and by what's being downloaded**; public-domain films, Linux distributions, Creative-Commons-licensed media, and content the user already owns and is re-acquiring are all common, unambiguously legal uses of this exact technology stack. HiveLive's UI includes a first-run acknowledgment that the user is responsible for the legality of the indexers and content they configure.
- The application's **plugin interface is protocol-based** (Torznab, standard metadata APIs) rather than shipping scrapers targeting specific piracy sites, keeping the maintained codebase itself squarely in "generic client" territory rather than "purpose-built circumvention tool" territory.
- Teams deploying HiveLive publicly (rather than for personal/household self-hosting) should have their own legal review appropriate to their jurisdiction and user base — this blueprint is written for the personal self-hosting use case the feature set describes.

---

## 19. Appendix

### 19.1 Environment variables (API/worker)

```
DATABASE_URL=postgresql://hivelive:secret@postgres:5432/hivelive
REDIS_URL=redis://redis:6379
HIVELIVE_MASTER_KEY=<32-byte base64, generated at first run>
SESSION_COOKIE_SECURE=true

# Metadata providers (user-supplied, entered via Settings UI or env for headless setup)
TMDB_API_KEY=
TVDB_API_KEY=
FANART_API_KEY=
OPENSUBTITLES_API_KEY=

# Default download client (can also be added purely via UI)
QBITTORRENT_URL=http://qbittorrent:8080
QBITTORRENT_USERNAME=
QBITTORRENT_PASSWORD=

# Paths
MEDIA_ROOT=/media
DOWNLOAD_STAGING_ROOT=/downloads

# Optional
PUID=1000
PGID=1000
HW_ACCEL=none   # none | qsv | nvenc | vaapi
```

### 19.2 Canonical library folder structure

```
/media
├── Movies/
│   └── Dune Part Two (2024)/
│       ├── Dune Part Two (2024) - 2160p.mkv
│       └── Dune Part Two (2024).en.srt
├── TV/
│   └── Severance/
│       ├── Season 01/
│       │   ├── Severance - S01E01 - Good News About Hell.mkv
│       │   └── Severance - S01E02 - Half Loop.mkv
│       └── Season 02/
└── Anime/
    └── Frieren Beyond Journeys End/
        └── Season 01/
            └── Frieren - S01E01.mkv
```

### 19.3 Suggested first sprint ticket breakdown (Phase 0 + start of Phase 1)

1. Scaffold pnpm workspace + Turbo config + shared TS config.
2. Prisma schema v1 + initial migration + seed script (creates a dev admin user).
3. Fastify server bootstrap: health check route, Prisma plugin, Redis plugin, session/auth plugin.
4. `IndexerService` + `JackettAdapter` + `/search` route (no UI yet, curl-testable).
5. Vite + React + Tailwind + shadcn scaffold, routing shell, auth-gated layout.
6. `SearchPage` wired to `/search` via TanStack Query, minimal results table.
7. Docker Compose dev stack (Postgres + Redis + API + web with hot reload).
8. CI: typecheck + lint + Prisma migration check on PR.

---

*End of blueprint. This document is intended as a living reference — as adapters, plugins, and phases 4–6 land, keep §6 (schema), §7 (API surface), and §11 (plugin interfaces) in sync with the actual codebase, since those three are what downstream contributors and plugin authors will rely on most.*
