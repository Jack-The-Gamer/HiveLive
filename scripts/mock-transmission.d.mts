export interface MockTransmissionTorrent {
  hash: string;
  name: string;
  size: number;
  labels: string[];
  downloadDir: string;
  activeMs: number;
  resumedAt: number | null;
  id: number;
}

export function startMockTransmission(options?: {
  port?: number;
  /** null = no authentication (Transmission's default). */
  username?: string | null;
  password?: string;
  durationMs?: number;
  /** 17 = Transmission 4.0 (labels on add), 16 = 3.0 (labels via torrent-set). */
  rpcVersion?: number;
  /** Write finished torrents to disk as copies of this file. */
  sampleFile?: string;
}): Promise<{ url: string; torrents: Map<string, MockTransmissionTorrent>; rotateSession(): string; close(): Promise<void> }>;
