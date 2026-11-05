# HiveLive — notes for Claude

- Source of truth for design: `docs/blueprint.md` (+ `docs/blueprint-addendum-1-p2p-index.md`). Follow its roadmap phases (§14). README lists where the code deliberately differs.
- pnpm 10 monorepo on Windows. Commands: `pnpm dev`, `pnpm typecheck`, `pnpm test`, `pnpm db:up`, `pnpm db:migrate`.
- Postgres + Redis run in Docker (`docker/docker-compose.dev.yml`); API/worker/web run on the host.
- Workspace packages export TypeScript source directly (no build step). Use `.js` extensions in relative imports.
- `@hivelive/shared` is imported by the browser bundle: no Node imports there except under `@hivelive/shared/node`.
- API routes are Fastify plugins receiving `RouteDeps` as options (see `apps/api/src/app.ts`). Validate bodies with zod schemas from `@hivelive/shared`; throw `HttpError` for expected failures.
- API tests hit real Postgres/Redis (`hivelive_test` DB, Redis DB 15). Docker must be up.
- New dependencies that run install scripts must be added to `onlyBuiltDependencies` in `pnpm-workspace.yaml`.
- No telemetry/analytics dependencies, ever (blueprint §12). No bundled indexers or content sources (§18).
