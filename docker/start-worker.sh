#!/bin/sh
# Background jobs: download sync, organizing, metadata, subtitles.
set -e
cd /app/apps/worker
exec node --import tsx src/index.ts
