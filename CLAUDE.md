# HiveLive — notes for Claude

- Source of truth for design: `docs/blueprint.md` (+ `docs/blueprint-addendum-1-p2p-index.md`). Follow its roadmap phases (§14). README lists where the code deliberately differs.
- pnpm 10 monorepo, developed on Windows; must keep working on Windows, macOS and Linux. Commands: `pnpm dev`, `pnpm typecheck`, `pnpm test` (`test:unit` needs no DB, `test:integration` does), `pnpm db:up`, `pnpm db:migrate`.
- Cross-platform rules: no `VAR=value cmd` or other shell-specific syntax in package.json scripts or docs (use flags, `.env`, or Node scripts); build paths with `node:path`; quote globs in pnpm `--filter`; shell scripts in `docker/` must stay LF (`.gitattributes`).
- Production: `docker/docker-compose.yml` (images `docker/Dockerfile.server`, `docker/Dockerfile.web`, `docker/Caddyfile`). The API container runs migrations on start (`docker/start-api.sh`). To check Linux locally (and run the FFmpeg tests, which skip without FFmpeg 4.4+): `pnpm test:linux` (`scripts/test-linux.mjs`, image `docker/Dockerfile.test`).
- Postgres + Redis run in Docker (`docker/docker-compose.dev.yml`); API/worker/web run on the host.
- Workspace packages export TypeScript source directly (no build step). Use `.js` extensions in relative imports.
- `@hivelive/shared` is imported by the browser bundle: no Node imports there except under `@hivelive/shared/node`.
- API routes are Fastify plugins receiving `RouteDeps` as options (see `apps/api/src/app.ts`). Validate bodies with zod schemas from `@hivelive/shared`; throw `HttpError` for expected failures.
- API and worker tests hit real Postgres/Redis (`hivelive_test` DB, Redis DB 15). Docker must be up. They share that DB, so `pnpm test` runs packages one at a time.
- Windows: `prisma generate` / `migrate dev` fails with EPERM while `pnpm dev` is running (the engine DLL is locked). Stop the dev server first.
- `migrate dev` refuses to run non-interactively when it would warn (e.g. new unique index). Instead: `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_DATABASE_URL" --script > prisma/migrations/<timestamp>_<name>/migration.sql`, then `migrate deploy`. Never pass the test or main DB as the shadow: Prisma wipes it.
- Mocks for tests and dev: `scripts/mock-indexer.mjs`, `scripts/mock-qbittorrent.mjs`, `scripts/mock-metadata.mjs` (importable from tests; types in the `.d.mts`). `.claude/launch.json` has a `hivelive-dev-mocks` entry pointing the app at the metadata mock.
- Never type real API keys (e.g. the user's TMDB key) into the app; the user enters those. The mock key in `mock-metadata.mjs` is fine for testing.
- Playback: `@hivelive/media` wraps FFmpeg (probe, HLS, subtitle extraction). `decidePlayback` in `@hivelive/shared` picks direct/remux/transcode from the probe and browser caps; the API's `TranscodeManager` runs one FFmpeg per user+file. Player time is absolute: `session.startSecs + video.currentTime`; subtitle tracks are shifted by the session start.
- Provider images must go through `cachedImageUrl()` (API image cache), never straight to the browser.
- Realtime: publish `ServerEvent`s with `publishEvent` (`@hivelive/shared/node`); the API relays them over Socket.IO.
- New dependencies that run install scripts must be added to `onlyBuiltDependencies` in `pnpm-workspace.yaml`.
- No telemetry/analytics dependencies, ever (blueprint §12). No bundled indexers or content sources (§18).
