export const MOCK_INDEXER_KEY: string;

export function startMockIndexer(options?: {
  port?: number;
  /** Also list what `pnpm mock:seeder` is sharing (default true). */
  seeded?: boolean;
  /** Log each search (default false; the CLI turns it on). */
  log?: boolean;
}): Promise<{ url: string; close(): Promise<void> }>;
