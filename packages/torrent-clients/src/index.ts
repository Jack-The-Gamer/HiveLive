import type { DownloadClientType } from "@hivelive/shared";
import { QBittorrentClient } from "./qbittorrent.js";
import { TransmissionClient } from "./transmission.js";
import type { TorrentClient, TorrentClientConfig } from "./types.js";

export * from "./types.js";
export { QBittorrentClient, qbStateToStatus } from "./qbittorrent.js";
export { TransmissionClient, trStatusToStatus } from "./transmission.js";

export function createTorrentClient(type: DownloadClientType | string, config: TorrentClientConfig): TorrentClient {
  switch (type) {
    case "qbittorrent":
      return new QBittorrentClient(config);
    case "transmission":
      return new TransmissionClient(config);
    default:
      throw new Error(`Unsupported download client "${type}"`);
  }
}

/** A saved download-client row (credentials encrypted), as both the API and worker load it. */
export interface StoredClientConfig {
  type: string;
  baseUrl: string;
  usernameEnc: string | null;
  passwordEnc: string | null;
}

export function clientFromStoredConfig(config: StoredClientConfig, decrypt: (sealed: string) => string): TorrentClient {
  return createTorrentClient(config.type, {
    baseUrl: config.baseUrl,
    username: config.usernameEnc ? decrypt(config.usernameEnc) : null,
    password: config.passwordEnc ? decrypt(config.passwordEnc) : null,
  });
}

/** Info hash from a magnet URI, if present. */
export function infoHashFromMagnet(magnet: string): string | null {
  return magnet.match(/xt=urn:btih:([a-z0-9]{40})/i)?.[1]?.toLowerCase() ?? null;
}
