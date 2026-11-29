import { PrismaClient } from "@prisma/client";
import { isPgliteUrl, openPglite, pgliteAdapter } from "./pglite.js";

export * from "@prisma/client";
export {
  loadBadPlays,
  loadP2pConfig,
  rememberBadPlay,
  replacePeerEntries,
  saveP2pSettings,
  saveP2pStatus,
  searchP2pEntries,
  trimStoredEntries,
  type AnnouncedEntry,
  type P2pConfig,
} from "./p2p-index.js";
export { downloadViewInclude, notificationViewInclude, toDownloadView, toNotificationView } from "./views.js";
export { isPgliteUrl, migratePglite } from "./pglite.js";
export { migrateDatabase } from "./migrate.js";
export { prismaTorrentStore, type StoredTorrent } from "./torrent-store.js";

/**
 * A Prisma client for DATABASE_URL: a Postgres server (postgresql://...), or lite mode's in-process PGlite
 * database (pglite:<folder> or pglite:memory), which applies migrations itself.
 */
export function createPrismaClient(databaseUrl?: string): PrismaClient {
  if (isPgliteUrl(databaseUrl)) // The adapter was built against Prisma 6.10 types; its runtime contract is the same (spike: full test suites).
    return new PrismaClient({ adapter: pgliteAdapter(openPglite(databaseUrl)) as never });
  return new PrismaClient(databaseUrl ? { datasourceUrl: databaseUrl } : undefined);
}
