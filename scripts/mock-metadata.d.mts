export const MOCK_TMDB_KEY: string;
export function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer;
export function startMockMetadata(options?: { port?: number; apiKey?: string }): Promise<{
  tmdbApi: string;
  tmdbImages: string;
  anilistApi: string;
  /** host:port, for the image allowlist. */
  host: string;
  readonly requests: number;
  close(): Promise<void>;
}>;
