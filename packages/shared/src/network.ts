import { z } from "zod";

/**
 * Binding torrent traffic to one network connection, such as a VPN's (addendum 3). Downloads, seeding and
 * streaming use it; everything else (metadata, subtitles, artwork, indexers) stays on the normal connection.
 */
export const TORRENT_NETWORK_SETTING = "torrentNetwork";

export const torrentNetworkInputSchema = z.object({
  /** The connection's name as this machine calls it, or null for any. */
  network: z.string().trim().min(1).max(200).nullable(),
});
export type TorrentNetworkInput = z.infer<typeof torrentNetworkInputSchema>;

/** What HiveLive knows locally about the connection (it never asks an outside service). */
export interface TorrentNetworkStatus {
  /** The chosen connection now; null = any. */
  network: { name: string; address: string | null; up: boolean } | null;
  /** Why the kill switch has paused torrents, or null. */
  suspended: string | null;
  suspendedAt: string | null;
  /** The port peers can connect to, once the engine is listening. */
  port: number | null;
}

export interface TorrentNetworkView {
  /** The saved setting. */
  network: string | null;
  /** This machine's connections (not loopback), with their IPv4 address. */
  connections: { name: string; address: string | null }[];
  status: TorrentNetworkStatus;
}

/** For everyone on Downloads: torrents are paused because the chosen connection is down. */
export interface TorrentPauseNotice {
  reason: string;
  since: string | null;
}
