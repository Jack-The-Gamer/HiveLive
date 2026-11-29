# HiveLive: one container running the API, the worker and the web app (apps/server). With DATABASE_URL it uses
# that Postgres server (docker-compose.yml) and applies migrations on start; without it, PGlite (Postgres in
# WebAssembly) in /data/db (docker-compose.lite.yml).
# Debian slim rather than Alpine: Prisma's engines and @node-rs/argon2 ship glibc builds for x64 and arm64.
# FFmpeg (5.1 on bookworm) probes files and converts the ones browsers can't play. It can encode on NVIDIA
# (NVENC, with the NVIDIA container toolkit) and VA-API GPUs; Intel's VA-API driver is included on x64.
# EXTRA_PACKAGES adds more, e.g. mesa-va-drivers for AMD GPUs (see README → Hardware acceleration).
FROM node:22-bookworm-slim AS base
ARG EXTRA_PACKAGES=""
RUN apt-get update \
  && drivers="" && if [ "$(dpkg --print-architecture)" = amd64 ]; then drivers=intel-media-va-driver; fi \
  && apt-get install -y --no-install-recommends openssl ca-certificates ffmpeg $drivers $EXTRA_PACKAGES \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@10.18.3
ENV CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /app

FROM base AS build
COPY . .
# @hivelive/db's postinstall generates the Prisma client for this platform.
RUN pnpm install --frozen-lockfile --filter "@hivelive/server..." --filter "@hivelive/web..." \
  && pnpm --filter @hivelive/web build

FROM base AS runtime
# HIVELIVE_INSTALL: Settings → Updates says to pull a new image instead of offering to update itself (addendum 4).
ENV NODE_ENV=production \
    HIVELIVE_INSTALL=docker \
    API_HOST=0.0.0.0 \
    API_PORT=3000 \
    DATA_DIR=/data \
    MEDIA_ROOT=/data/media \
    CACHE_ROOT=/data/cache \
    DOWNLOADS_ROOT=/data/downloads \
    PLUGINS_DIR=/data/plugins \
    WEB_ROOT=/app/apps/web/dist
COPY --from=build /app /app
# Runs as any user (compose sets PUID:PGID); only /data is written. Without a mounted folder, /data belongs to
# the image's node user (uid 1000, the compose default).
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
WORKDIR /app/apps/server
CMD ["node", "--import", "tsx", "src/main.ts"]
