import { randomUUID } from "node:crypto";
import pg from "pg";
import type { PrismaClient } from "@hivelive/db";

/**
 * Short-lived shared state: sessions, caches, rate-limit counters, and realtime events. Kept in the database
 * (DbStore), so the API and worker share it whether they run in one process or two.
 */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  /** Without ttlSeconds the value stays until deleted. */
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  setMany(entries: Array<{ key: string; value: string; ttlSeconds?: number }>): Promise<void>;
  /** Gets a value and pushes its expiry forward. */
  touch(key: string, ttlSeconds: number): Promise<string | null>;
  del(...keys: string[]): Promise<void>;
  /** Adds 1 (atomically). ttlSeconds sets the expiry when this creates the key. */
  incr(key: string, ttlSeconds?: number): Promise<number>;
  /** Keys starting with prefix. */
  keys(prefix: string): Promise<string[]>;
  /** Sends a message to everyone subscribed to channel; returns how many subscribers in this process got it. */
  publish(channel: string, message: string): Promise<number>;
  /** Returns a function that unsubscribes. */
  subscribe(channel: string, onMessage: (message: string) => void): Promise<() => Promise<void>>;
  ping(): Promise<boolean>;
  /** Drops everything (tests). */
  flush(): Promise<void>;
  close(): Promise<void>;
}

export interface DbStoreOptions {
  /**
   * A Postgres server's URL. Events then also reach other processes using the same database (Postgres
   * LISTEN/NOTIFY), for running the API and worker separately. Leave unset for PGlite (always one process).
   */
  listenUrl?: string | null;
  /** How often expired keys are deleted. Default 60s. */
  sweepMs?: number;
  log?: (message: string) => void;
}

/** The Postgres notification channel all of HiveLive's events travel on. */
const NOTIFY_CHANNEL = "hivelive_events";
/** Postgres refuses notification payloads of 8000 bytes or more; bigger messages go through a key instead. */
const MAX_NOTIFY_BYTES = 7_000;
/** How long a big message waits in the store for other processes to read it. */
const REF_TTL_SECONDS = 60;
const REF_PREFIX = "hl:event-ref:";
const MAX_RECONNECT_MS = 30_000;

interface Notice {
  /** The publishing store, so it doesn't deliver its own message twice. */
  o: string;
  c: string;
  m?: string;
  /** Key holding a message too big to notify. */
  r?: string;
}

const msFromNow = (ttlSeconds?: number) => (ttlSeconds ? BigInt(Date.now() + ttlSeconds * 1000) : null);
const isLive = (row: { expiresAt: bigint | null } | null): row is { expiresAt: bigint | null } =>
  row !== null && (row.expiresAt === null || row.expiresAt > BigInt(Date.now()));

/** The key-value store, as rows in the KvEntry table, with pub/sub in this process and (optionally) across processes. */
export class DbStore implements KeyValueStore {
  private readonly id = randomUUID();
  private readonly channels = new Map<string, Set<(message: string) => void>>();
  private readonly sweeper: NodeJS.Timeout;
  private listener: Promise<pg.Client | null> | null = null;
  private reconnectMs = 1_000;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: DbStoreOptions = {},
  ) {
    this.sweeper = setInterval(() => void this.sweep(), options.sweepMs ?? 60_000);
    this.sweeper.unref();
  }

  private log(message: string) {
    (this.options.log ?? console.warn)(message);
  }

  async get(key: string) {
    const row = await this.prisma.kvEntry.findUnique({ where: { key } });
    return isLive(row) ? row.value : null;
  }

  async set(key: string, value: string, ttlSeconds?: number) {
    const expiresAt = msFromNow(ttlSeconds);
    await this.prisma.kvEntry.upsert({ where: { key }, create: { key, value, expiresAt }, update: { value, expiresAt } });
  }

  async setMany(entries: Array<{ key: string; value: string; ttlSeconds?: number }>) {
    if (!entries.length) return;
    await this.prisma.$transaction(
      entries.map((e) => {
        const expiresAt = msFromNow(e.ttlSeconds);
        return this.prisma.kvEntry.upsert({
          where: { key: e.key },
          create: { key: e.key, value: e.value, expiresAt },
          update: { value: e.value, expiresAt },
        });
      }),
    );
  }

  async touch(key: string, ttlSeconds: number) {
    const row = await this.prisma.kvEntry.findUnique({ where: { key } });
    if (!isLive(row)) return null;
    const expiresAt = BigInt(Date.now() + ttlSeconds * 1000);
    // Sessions are touched on every request: only write when the expiry moves by more than a little
    // (a minute, or a tenth of the TTL if that's shorter).
    const slack = BigInt(Math.min(60_000, ttlSeconds * 100));
    if (row.expiresAt === null || expiresAt - row.expiresAt > slack) {
      await this.prisma.kvEntry.updateMany({ where: { key }, data: { expiresAt } });
    }
    return row.value;
  }

  async del(...keys: string[]) {
    if (keys.length) await this.prisma.kvEntry.deleteMany({ where: { key: { in: keys } } });
  }

  async incr(key: string, ttlSeconds?: number) {
    const now = BigInt(Date.now());
    const expiresAt = msFromNow(ttlSeconds);
    // One statement, so parallel calls can't both read the same count. An expired key starts again at 1.
    const rows = await this.prisma.$queryRaw<Array<{ value: string }>>`
      INSERT INTO "KvEntry" ("key", "value", "expiresAt") VALUES (${key}, '1', ${expiresAt})
      ON CONFLICT ("key") DO UPDATE SET
        "value" = CASE WHEN "KvEntry"."expiresAt" <= ${now} THEN '1'
                       ELSE (COALESCE(NULLIF("KvEntry"."value", ''), '0')::bigint + 1)::text END,
        "expiresAt" = CASE WHEN "KvEntry"."expiresAt" <= ${now} THEN EXCLUDED."expiresAt" ELSE "KvEntry"."expiresAt" END
      RETURNING "value"`;
    return Number(rows[0]!.value);
  }

  async keys(prefix: string) {
    const rows = await this.prisma.kvEntry.findMany({
      where: { key: { startsWith: prefix }, OR: [{ expiresAt: null }, { expiresAt: { gt: BigInt(Date.now()) } }] },
      select: { key: true },
    });
    // startsWith becomes LIKE, where "_" and "%" are wildcards: check the prefix exactly.
    return rows.map((r) => r.key).filter((k) => k.startsWith(prefix));
  }

  async publish(channel: string, message: string) {
    const count = this.deliver(channel, message);
    if (this.options.listenUrl) {
      let notice: Notice = { o: this.id, c: channel, m: message };
      if (Buffer.byteLength(JSON.stringify(notice)) > MAX_NOTIFY_BYTES) {
        const ref = `${REF_PREFIX}${randomUUID()}`;
        await this.set(ref, message, REF_TTL_SECONDS);
        notice = { o: this.id, c: channel, r: ref };
      }
      await this.prisma.$executeRaw`SELECT pg_notify(${NOTIFY_CHANNEL}, ${JSON.stringify(notice)})`;
    }
    return count;
  }

  /** Hands a message to this process's subscribers, asynchronously: a publisher never runs subscriber code inside its own call. */
  private deliver(channel: string, message: string): number {
    const subs = this.channels.get(channel);
    if (!subs?.size) return 0;
    for (const cb of subs) setImmediate(() => cb(message));
    return subs.size;
  }

  async subscribe(channel: string, onMessage: (message: string) => void) {
    let subs = this.channels.get(channel);
    if (!subs) this.channels.set(channel, (subs = new Set()));
    subs.add(onMessage);
    if (this.options.listenUrl) await this.listen();
    return async () => void subs.delete(onMessage);
  }

  /** Starts listening for other processes' events (once). A failure is logged and retried, not thrown. */
  private listen(): Promise<pg.Client | null> {
    this.listener ??= this.connectListener();
    return this.listener;
  }

  private async connectListener(): Promise<pg.Client | null> {
    const client = new pg.Client({ connectionString: this.options.listenUrl! });
    const lost = (err?: Error) => {
      if (this.closed) return;
      this.log(`Lost the database connection for events${err ? ` (${err.message})` : ""}; reconnecting`);
      client.removeAllListeners();
      void client.end().catch(() => {});
      this.listener = null;
      this.scheduleReconnect();
    };
    try {
      client.on("notification", (n) => {
        if (n.channel === NOTIFY_CHANNEL && n.payload) void this.onNotice(n.payload);
      });
      await client.connect();
      await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
      client.on("error", lost);
      client.on("end", () => lost());
      this.reconnectMs = 1_000;
      if (this.closed) await client.end();
      return client;
    } catch (err) {
      lost(err as Error);
      return null;
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.closed) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) void this.listen();
    }, this.reconnectMs);
    this.reconnectTimer.unref();
    this.reconnectMs = Math.min(this.reconnectMs * 2, MAX_RECONNECT_MS);
  }

  private async onNotice(payload: string) {
    try {
      const notice = JSON.parse(payload) as Notice;
      if (notice.o === this.id || !this.channels.get(notice.c)?.size) return;
      const message = notice.r ? await this.get(notice.r) : notice.m;
      if (message != null) this.deliver(notice.c, message);
    } catch (err) {
      this.log(`Ignored an event from the database: ${(err as Error).message}`);
    }
  }

  async ping() {
    return this.prisma.$queryRaw`SELECT 1`.then(() => true, () => false);
  }

  async flush() {
    await this.prisma.kvEntry.deleteMany();
  }

  async close() {
    this.closed = true;
    clearInterval(this.sweeper);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.channels.clear();
    const client = await this.listener?.catch(() => null);
    if (client) {
      client.removeAllListeners();
      await client.end().catch(() => {});
    }
  }

  private async sweep() {
    try {
      await this.prisma.kvEntry.deleteMany({ where: { expiresAt: { lte: BigInt(Date.now()) } } });
    } catch (err) {
      this.log(`Couldn't delete expired keys: ${(err as Error).message}`);
    }
  }
}
