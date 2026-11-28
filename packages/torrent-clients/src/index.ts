import type { DownloadClientType } from "@hivelive/shared";
import type { BuiltinClient } from "./builtin.js";
import { QBittorrentClient } from "./qbittorrent.js";
import { TransmissionClient } from "./transmission.js";
import { TorrentClientError, type TorrentClient, type TorrentClientConfig } from "./types.js";

export * from "./types.js";
export { BuiltinClient, type BuiltinClientOptions } from "./builtin.js";
export { QBittorrentClient, qbStateToStatus } from "./qbittorrent.js";
export { TransmissionClient, trStatusToStatus } from "./transmission.js";

/** An external download client (qBittorrent or Transmission). The built-in one comes from resolveClient. */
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
  downloadLimitKib?: number | null;
  uploadLimitKib?: number | null;
}

export function clientFromStoredConfig(config: StoredClientConfig, decrypt: (sealed: string) => string): TorrentClient {
  return createTorrentClient(config.type, {
    baseUrl: config.baseUrl,
    username: config.usernameEnc ? decrypt(config.usernameEnc) : null,
    password: config.passwordEnc ? decrypt(config.passwordEnc) : null,
  });
}

/** The built-in client is chosen but this process doesn't have it (the API and worker run separately). */
export class BuiltinUnavailableError extends TorrentClientError {
  constructor() {
    super(
      "The built-in download client only runs when HiveLive is a single process (not --role api or --role worker). Choose qBittorrent or Transmission in Settings.",
    );
  }
}

/**
 * The download client to use: the saved one, or the built-in client when none is saved. null when there's
 * neither. `builtin` is this process's built-in client, if it has one.
 */
export function resolveClient(
  config: StoredClientConfig | null,
  decrypt: (sealed: string) => string,
  builtin: BuiltinClient | null,
): TorrentClient | null {
  if (!config) return builtin;
  if (config.type === "builtin") {
    if (!builtin) throw new BuiltinUnavailableError();
    builtin.configure({ downloadLimitKib: config.downloadLimitKib ?? null, uploadLimitKib: config.uploadLimitKib ?? null });
    return builtin;
  }
  return clientFromStoredConfig(config, decrypt);
}

/** Info hash from a magnet URI, if present. */
export function infoHashFromMagnet(magnet: string): string | null {
  return magnet.match(/xt=urn:btih:([a-z0-9]{40})/i)?.[1]?.toLowerCase() ?? null;
}
