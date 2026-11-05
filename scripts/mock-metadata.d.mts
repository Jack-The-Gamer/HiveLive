export const MOCK_TMDB_KEY: string;
export const MOCK_OPENSUBTITLES_KEY: string;
export const MOCK_OPENSUBTITLES_LOGIN: { username: string; password: string };
export function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer;
export function startMockMetadata(options?: { port?: number; apiKey?: string }): Promise<{
  tmdbApi: string;
  tmdbImages: string;
  anilistApi: string;
  openSubtitlesApi: string;
  /** host:port, for the image allowlist. */
  host: string;
  readonly requests: number;
  close(): Promise<void>;
}>;
