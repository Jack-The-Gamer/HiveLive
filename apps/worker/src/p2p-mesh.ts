/// <reference path="./bittorrent-dht.d.ts" />
import { createHash } from "node:crypto";
import { createServer, connect, type Server, type Socket } from "node:net";
import type DHT from "bittorrent-dht";
import type { PrismaClient } from "@hivelive/db";
import { replacePeerEntries } from "@hivelive/db";
import { P2P_INDEX_SWARM, type P2pAnnounce, type P2pEntryDraft } from "@hivelive/shared";
import { announceFromPeer, IndexChannel, sealP2pEntry, type IndexIdentity } from "@hivelive/shared/node";

const MAX_BYTES = 2_000_000;
const MAX_PEERS = 16;
const DIAL_AT_ONCE = 4;
const PEER_TIMEOUT_MS = 8_000;

export interface IndexPeer {
  host: string;
  port: number;
}

export interface P2pMeshOptions {
  prisma: PrismaClient;
  /** TCP port other HiveLives connect to. 0 picks a free one. */
  port?: number;
  log?: Pick<Console, "info" | "warn" | "error">;
  /** Tests pass peers directly. Otherwise peers are found on the public DHT. */
  discover?: () => Promise<IndexPeer[]>;
}

/**
 * One HiveLive's place in the people's library. There is no central index: opted-in installs find each other
 * on the public DHT and exchange titles and torrent ids. Addresses are not stored.
 */
export class P2pMesh {
  private server: Server | null = null;
  private listenPort = 0;
  private current: P2pAnnounce | null = null;
  private identity: IndexIdentity | null = null;
  private connections = 0;
  private dht: DHT | null = null;
  private readonly log: Pick<Console, "info" | "warn" | "error">;

  constructor(private readonly opts: P2pMeshOptions) {
    this.log = opts.log ?? console;
  }

  /**
   * Gives our listings to peers we can reach, and keeps whatever they send back.
   * `stay` keeps the port open. Sharing stays up even when this library is empty, so we can still receive.
   * Turning sharing off passes `stay: false`: we send an empty list, then stop listening.
   */
  async publish(body: P2pAnnounce, opts?: { stay?: boolean; identity?: IndexIdentity }): Promise<{ reached: number; error: string | null }> {
    const identity = opts?.identity;
    if (!identity) return { reached: 0, error: "This install has no index key." };
    this.identity = identity;
    this.current = body;
    const stay = opts?.stay ?? body.entries.length > 0;
    try {
      await this.listen();
    } catch (err) {
      return { reached: 0, error: err instanceof Error ? err.message : "Couldn't listen for other HiveLives." };
    }

    let peers: IndexPeer[] = [];
    try {
      peers = (await this.peers()).filter((peer) => peer.port > 0).slice(0, MAX_PEERS);
    } catch (err) {
      if (!stay) await this.stop();
      return { reached: 0, error: err instanceof Error ? err.message : "Couldn't find other HiveLives." };
    }

    let reached = 0;
    let error: string | null = null;
    await mapPool(peers, DIAL_AT_ONCE, async (peer) => {
      try {
        const remote = await dial(peer, body, identity);
        await this.keep(remote);
        reached += 1;
      } catch (err) {
        error ??= err instanceof Error ? err.message : "A peer didn't answer.";
      }
    });

    if (!stay) await this.stop();
    return { reached, error: reached > 0 ? null : error };
  }

  async close(): Promise<void> {
    await this.stop();
  }

  private async peers(): Promise<IndexPeer[]> {
    if (this.opts.discover) return this.opts.discover();
    const dht = await this.dhtClient();
    return lookupPeers(dht, swarmInfoHash(), this.listenPort);
  }

  private async listen(): Promise<void> {
    if (this.server) return;
    const server = createServer((socket) => {
      if (this.connections >= 8) {
        socket.destroy();
        return;
      }
      this.connections += 1;
      void this.answer(socket).finally(() => {
        this.connections -= 1;
      });
    });
    server.on("error", (err) => this.log.warn(`P2P index: ${err.message}`));
    const port = this.opts.port ?? 0;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "0.0.0.0", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    this.listenPort = address && typeof address === "object" ? address.port : port;
    this.server = server;
  }

  private async answer(socket: Socket): Promise<void> {
    socket.on("error", () => socket.destroy());
    try {
      const identity = this.identity;
      if (!identity) return;
      const remote = await speak(socket, this.current ?? { peerId: identity.peerId, entries: [] }, "listener", identity);
      await this.keep(remote);
    } catch (err) {
      this.log.warn(`P2P index: ${err instanceof Error ? err.message : "A peer sent something we couldn't use."}`);
    } finally {
      socket.end();
    }
  }

  /** Stores a peer's listings under their random id. A listing of ours is ignored, and so is a bad one. */
  private async keep(remote: P2pAnnounce): Promise<void> {
    if (remote.peerId === this.current?.peerId) return;
    const entries = remote.entries.flatMap((entry) => {
      const { seeding, metadataHash: claimed, ...draft } = entry;
      const sealed = sealP2pEntry(draft as P2pEntryDraft);
      // A hash that doesn't match the fields is a damaged record, not a listing we rewrite.
      if (sealed.metadataHash !== claimed) return [];
      return [{ ...sealed, seeding }];
    });
    await replacePeerEntries(this.opts.prisma, remote.peerId, entries);
  }

  private async dhtClient(): Promise<DHT> {
    if (this.dht) return this.dht;
    const { default: DHTClient } = await import("bittorrent-dht");
    const dht = new DHTClient();
    try {
      await new Promise<void>((resolve, reject) => {
        dht.once("error", reject);
        dht.listen(0, () => {
          dht.removeListener("error", reject);
          resolve();
        });
      });
    } catch (err) {
      dht.destroy();
      throw err;
    }
    dht.on("error", (err) => this.log.warn({ err }, "The index couldn't use the DHT."));
    this.dht = dht;
    return dht;
  }

  private async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.listenPort = 0;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const dht = this.dht;
    this.dht = null;
    if (dht) await new Promise<void>((resolve) => dht.destroy(() => resolve()));
  }
}

function swarmInfoHash(): Buffer {
  return createHash("sha1").update(P2P_INDEX_SWARM).digest();
}

/** Looks up the people's-library swarm and announces the port we answer on. */
export function lookupPeers(dht: DHT, infoHash: Buffer, port: number): Promise<IndexPeer[]> {
  const found = new Map<string, IndexPeer>();
  const onPeer = (peer: IndexPeer, hash: Buffer) => {
    if (!hash.equals(infoHash) || !peer.host || peer.port <= 0) return;
    found.set(`${peer.host}:${peer.port}`, { host: peer.host, port: peer.port });
  };
  dht.on("peer", onPeer);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      dht.removeListener("peer", onPeer);
      settle();
    };
    const timer = setTimeout(() => finish(() => resolve([...found.values()])), 15_000);
    dht.lookup(infoHash, (err) => {
      if (err) {
        finish(() => reject(err));
        return;
      }
      dht.announce(infoHash, port, (announceErr) => {
        if (announceErr) finish(() => reject(announceErr));
        else finish(() => resolve([...found.values()]));
      });
    });
  });
}

async function dial(peer: IndexPeer, ours: P2pAnnounce, identity: IndexIdentity): Promise<P2pAnnounce> {
  const socket = connect({ host: peer.host, port: peer.port });
  socket.on("error", () => socket.destroy());
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Couldn't reach a peer.")), PEER_TIMEOUT_MS);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    return await speak(socket, ours, "dialer", identity);
  } finally {
    socket.end();
  }
}

/**
 * Greetings first, then the listings. The side that opened the connection writes first.
 * The listing itself is encrypted; the greeting only carries the keys.
 */
async function speak(socket: Socket, ours: P2pAnnounce, role: "dialer" | "listener", identity: IndexIdentity): Promise<P2pAnnounce> {
  const channel = role === "dialer" ? IndexChannel.dialer(identity) : IndexChannel.listener(identity);
  const json = Buffer.from(JSON.stringify(ours));
  if (json.length > MAX_BYTES - 64) throw new Error("This library is too large to share.");
  if (role === "dialer") {
    await write(socket, frame(channel.hello()));
    channel.takeHello(await readFrame(socket));
    await write(socket, frame(channel.seal(json)));
    return announceFromPeer(channel.open(await readFrame(socket)), channel.remotePeerId());
  }
  channel.takeHello(await readFrame(socket));
  await write(socket, frame(channel.hello()));
  const remote = announceFromPeer(channel.open(await readFrame(socket)), channel.remotePeerId());
  await write(socket, frame(channel.seal(json)));
  return remote;
}

function frame(body: Buffer): Buffer {
  if (body.length > MAX_BYTES) throw new Error("This library is too large to share.");
  const out = Buffer.alloc(4 + body.length);
  out.writeUInt32BE(body.length, 0);
  body.copy(out, 4);
  return out;
}

function readFrame(socket: Socket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => fail(new Error("A peer didn't finish sending.")), PEER_TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4) return;
      const length = buf.readUInt32BE(0);
      if (length > MAX_BYTES) return fail(new Error("A peer sent too much."));
      if (buf.length < 4 + length) return;
      cleanup();
      resolve(buf.subarray(4, 4 + length));
    };
    const onEnd = () => fail(new Error("A peer closed the connection."));
    const onError = (err: Error) => fail(err);
    function fail(err: Error) {
      cleanup();
      reject(err);
    }
    function cleanup() {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("error", onError);
    }
    socket.on("data", onData);
    socket.on("end", onEnd);
    socket.on("error", onError);
  });
}

function write(socket: Socket, frame: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(frame, (err) => (err ? reject(err) : resolve()));
  });
}

async function mapPool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Math.min(size, items.length);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < items.length) {
        const item = items[next];
        next += 1;
        if (item !== undefined) await fn(item);
      }
    }),
  );
}
