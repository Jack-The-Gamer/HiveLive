# HiveLive

Self-hosted media manager: search your own indexers, stream, and keep a clean library with metadata.
Design docs live in [`docs/`](docs/) — start with [`docs/blueprint.md`](docs/blueprint.md).

**Status:** Phase 1 in progress.
- Done: foundations (Phase 0), indexer settings (Jackett, Prowlarr, generic Torznab) and unified search.
- Next: qBittorrent downloads, organizing files into the library, playback.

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

### Trying Search without Jackett or Prowlarr

`pnpm mock:indexer` starts a fake indexer that lists a few public-domain and Creative Commons films (made-up hashes, nothing downloads). In **Settings → Indexers → Add**, choose **Torznab (generic)**, URL `http://127.0.0.1:9118/api`, API key `dev-mock-key`. Then search for e.g. "night of the living dead" or "bunny".

## Layout

```
apps/
  api/       Fastify REST API (auth, health; more routes per roadmap phase)
  worker/    BullMQ background jobs (organize library, fetch metadata, ...)
  web/       React + Vite + Tailwind single-page app
packages/
  db/        Prisma schema, migrations, and client
  indexer-adapters/  Jackett, Prowlarr and Torznab clients (plugin interface, blueprint §11)
  shared/    Types and zod schemas shared by API and web
docker/      Dev Compose stack (Postgres + Redis)
docs/        Concept, blueprint, and addenda
```

## Differences from the blueprint so far

- The Prisma schema lives in `packages/db` (not `apps/api/prisma`) so the API and worker share one client.
- Login sessions are stored only in Redis, so there's no `Session` table.
- Stored credentials use AES-256-GCM (Node's built-in crypto) instead of libsodium secretbox.
- Prowlarr is searched through its own REST API rather than Torznab, so one entry covers all its indexers.
- API and worker run TypeScript directly with `tsx`; production Docker images come in a later phase.
- Using React 19 (the blueprint says 18) and Tailwind v4. shadcn/ui isn't added yet; there are a few small hand-written components in `apps/web/src/components/ui.tsx`.
