import type { Prisma, PrismaClient } from "@hivelive/db";
import { networkConnections, type EngineProcess } from "@hivelive/torrent-clients/engine";
import {
  TORRENT_NETWORK_SETTING,
  type TorrentNetworkInput,
  type TorrentNetworkStatus,
  type TorrentNetworkView,
  type TorrentPauseNotice,
} from "@hivelive/shared";

export interface NetworkServiceDeps {
  prisma: PrismaClient;
  /** The torrent engine (streaming, and the built-in client when it's in this process). */
  engine: Pick<EngineProcess, "setNetwork" | "status">;
}

/** Reads the saved connection for torrents; null = any (addendum 3). */
export async function savedTorrentNetwork(prisma: PrismaClient): Promise<string | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: TORRENT_NETWORK_SETTING } });
  const name = (row?.value as { network?: unknown } | null)?.network;
  return typeof name === "string" && name ? name : null;
}

/** Settings → Download client → Network connection: which connection torrent traffic may use, and its state. */
export class NetworkService {
  constructor(private readonly deps: NetworkServiceDeps) {}

  /** Applies the saved setting (before the engine starts, so it starts bound). */
  async init(): Promise<void> {
    await this.deps.engine.setNetwork(await savedTorrentNetwork(this.deps.prisma));
  }

  async view(): Promise<TorrentNetworkView> {
    return {
      network: await savedTorrentNetwork(this.deps.prisma),
      connections: networkConnections(),
      status: await this.status(),
    };
  }

  async save(input: TorrentNetworkInput): Promise<TorrentNetworkView> {
    const value = { network: input.network } as Prisma.InputJsonValue;
    await this.deps.prisma.appSetting.upsert({
      where: { key: TORRENT_NETWORK_SETTING },
      create: { key: TORRENT_NETWORK_SETTING, value },
      update: { value },
    });
    // Restarts the engine (progress saved) if it's running.
    await this.deps.engine.setNetwork(input.network);
    return this.view();
  }

  private async status(): Promise<TorrentNetworkStatus> {
    const s = await this.deps.engine.status();
    return { network: s.network, suspended: s.suspended, suspendedAt: s.suspendedAt, port: s.port };
  }

  /** For the notice on Downloads. */
  async pauseNotice(): Promise<TorrentPauseNotice | null> {
    const s = await this.deps.engine.status().catch(() => null);
    return s?.suspended ? { reason: s.suspended, since: s.suspendedAt } : null;
  }
}
