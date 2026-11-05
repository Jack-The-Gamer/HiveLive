#!/bin/sh
# Runs inside the Linux test container started by `pnpm test:linux` (scripts/test-linux.mjs):
# copies the repo without host node_modules or .env (settings come from the container), installs, then runs
# the given pnpm command.
set -e
mkdir -p /work
cd /src
tar --exclude=node_modules --exclude=./data --exclude=./.git --exclude=./.env --exclude=./docker/hivelive-data -cf - . | tar -xf - -C /work
cd /work
pnpm install --frozen-lockfile >/dev/null 2>&1
echo "Installed on $(uname -sm), $(ffmpeg -hide_banner -version | head -1 | cut -d' ' -f1-3)"
exec pnpm "$@"
