#!/bin/sh
# Apply any pending database migrations, then start the API.
set -e
cd /app/packages/db
./node_modules/.bin/prisma migrate deploy
cd /app/apps/api
exec node --import tsx src/server.ts
