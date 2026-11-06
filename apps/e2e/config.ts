import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where the test server listens. */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3399);
export const E2E_URL = `http://127.0.0.1:${E2E_PORT}`;

/** Accounts on the throwaway test server only. */
export const ADMIN = { username: "e2e-admin", password: "e2e-admin-password" };
export const MOCK_QBIT_LOGIN = { username: "admin", password: "adminadmin" };
export { MOCK_INDEXER_KEY } from "../../scripts/mock-indexer.mjs";
export { MOCK_TMDB_KEY } from "../../scripts/mock-metadata.mjs";

export const mocksFile = join(dirname(fileURLToPath(import.meta.url)), ".tmp", "mocks.json");

/** The fake services' addresses, written by server.ts. */
export function mocks(): { indexerUrl: string; qbittorrentUrl: string; downloadsDir: string } {
  return JSON.parse(readFileSync(mocksFile, "utf8"));
}
