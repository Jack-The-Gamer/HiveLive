export interface MockTorrent {
  hash: string;
  name: string;
  size: number;
  tags: string[];
  savePath: string;
  activeMs: number;
  resumedAt: number | null;
}

export function startMockQbittorrent(options?: {
  port?: number;
  /** null = no authentication (like qBittorrent's localhost bypass). */
  username?: string | null;
  password?: string;
  durationMs?: number;
  apiVersion?: string;
  /** Write finished torrents to disk as copies of this file. */
  sampleFile?: string;
}): Promise<{ url: string; torrents: Map<string, MockTorrent>; close(): Promise<void> }>;
