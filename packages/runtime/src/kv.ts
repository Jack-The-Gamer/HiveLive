import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Redis } from "ioredis";

/**
 * Short-lived shared state: sessions, caches and realtime events. Redis in the normal setup (the API and worker
 * are separate processes); memory in lite mode (one process).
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
  /** Sends a message to everyone subscribed to channel; returns how many got it. */
  publish(channel: string, message: string): Promise<number>;
  /** Returns a function that unsubscribes. */
  subscribe(channel: string, onMessage: (message: string) => void): Promise<() => Promise<void>>;
  ping(): Promise<boolean>;
  /** Drops everything (tests). */
  flush(): Promise<void>;
  close(): Promise<void>;
  /** The Redis client, when there is one (the login rate limiter shares it). */
  readonly redis?: Redis;
}

const escapeGlob = (s: string) => s.replace(/[*?[\]\\]/g, "\\$&");

export class RedisStore implements KeyValueStore {
  readonly redis: Redis;
  private readonly subscribers = new Set<Redis>();

  constructor(url: string) {
    this.redis = new Redis(url);
  }

  get(key: string) {
    return this.redis.get(key);
  }

  async set(key: string, value: string, ttlSeconds?: number) {
    if (ttlSeconds) await this.redis.set(key, value, "EX", ttlSeconds);
    else await this.redis.set(key, value);
  }

  async setMany(entries: Array<{ key: string; value: string; ttlSeconds?: number }>) {
    const pipeline = this.redis.pipeline();
    for (const e of entries) {
      if (e.ttlSeconds) pipeline.set(e.key, e.value, "EX", e.ttlSeconds);
      else pipeline.set(e.key, e.value);
    }
    await pipeline.exec();
  }

  touch(key: string, ttlSeconds: number) {
    return this.redis.getex(key, "EX", ttlSeconds);
  }

  async del(...keys: string[]) {
    if (keys.length) await this.redis.del(...keys);
  }

  async incr(key: string, ttlSeconds?: number) {
    const n = await this.redis.incr(key);
    if (n === 1 && ttlSeconds) await this.redis.expire(key, ttlSeconds);
    return n;
  }

  async keys(prefix: string) {
    const found: string[] = [];
    let cursor = "0";
    do {
      const [next, batch] = await this.redis.scan(cursor, "MATCH", `${escapeGlob(prefix)}*`, "COUNT", 200);
      found.push(...batch);
      cursor = next;
    } while (cursor !== "0");
    return found;
  }

  publish(channel: string, message: string) {
    return this.redis.publish(channel, message);
  }

  async subscribe(channel: string, onMessage: (message: string) => void) {
    const sub = this.redis.duplicate();
    this.subscribers.add(sub);
    await sub.subscribe(channel);
    sub.on("message", (ch: string, message: string) => {
      if (ch === channel) onMessage(message);
    });
    return async () => {
      this.subscribers.delete(sub);
      await sub.quit().catch(() => {});
    };
  }

  ping() {
    return this.redis.ping().then((r) => r === "PONG", () => false);
  }

  async flush() {
    await this.redis.flushdb();
  }

  async close() {
    await Promise.allSettled([...this.subscribers].map((s) => s.quit()));
    this.subscribers.clear();
    await this.redis.quit().catch(() => {});
  }
}

export interface MemoryStoreOptions {
  /** Keeps keys with these prefixes (e.g. sessions) in a file, so they survive restarts. */
  persist?: { file: string; prefixes: string[] };
}

interface Entry {
  value: string;
  /** ms since epoch; undefined = no expiry */
  expiresAt?: number;
}

/** Saved at most this often after a change (sessions' sliding expiry changes on every request). */
const PERSIST_DELAY_MS = 5_000;
const SWEEP_MS = 60_000;

/** Lite mode's store: a Map with expiry, plus in-process pub/sub. */
export class MemoryStore implements KeyValueStore {
  private readonly data = new Map<string, Entry>();
  private readonly channels = new Map<string, Set<(message: string) => void>>();
  private readonly sweeper: NodeJS.Timeout;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: MemoryStoreOptions = {}) {
    this.load();
    this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
    this.sweeper.unref();
  }

  private live(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (e?.expiresAt !== undefined && e.expiresAt <= Date.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  private changed(key: string) {
    const persist = this.options.persist;
    if (!persist || !persist.prefixes.some((p) => key.startsWith(p)) || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.save(), PERSIST_DELAY_MS);
    this.saveTimer.unref();
  }

  private put(key: string, value: string, ttlSeconds?: number) {
    this.data.set(key, { value, expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined });
    this.changed(key);
  }

  async get(key: string) {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlSeconds?: number) {
    this.put(key, value, ttlSeconds);
  }

  async setMany(entries: Array<{ key: string; value: string; ttlSeconds?: number }>) {
    for (const e of entries) this.put(e.key, e.value, e.ttlSeconds);
  }

  async touch(key: string, ttlSeconds: number) {
    const e = this.live(key);
    if (!e) return null;
    e.expiresAt = Date.now() + ttlSeconds * 1000;
    this.changed(key);
    return e.value;
  }

  async del(...keys: string[]) {
    for (const k of keys) if (this.data.delete(k)) this.changed(k);
  }

  async incr(key: string, ttlSeconds?: number) {
    const e = this.live(key);
    const n = (e ? Number.parseInt(e.value, 10) || 0 : 0) + 1;
    const expiresAt = e ? e.expiresAt : ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined;
    this.data.set(key, { value: String(n), expiresAt });
    this.changed(key);
    return n;
  }

  async keys(prefix: string) {
    return [...this.data.keys()].filter((k) => k.startsWith(prefix) && this.live(k));
  }

  async publish(channel: string, message: string) {
    const subs = this.channels.get(channel);
    if (!subs?.size) return 0;
    // Asynchronous, like Redis: a publisher never runs subscriber code inside its own call.
    for (const cb of subs) setImmediate(() => cb(message));
    return subs.size;
  }

  async subscribe(channel: string, onMessage: (message: string) => void) {
    let subs = this.channels.get(channel);
    if (!subs) this.channels.set(channel, (subs = new Set()));
    subs.add(onMessage);
    return async () => void subs.delete(onMessage);
  }

  async ping() {
    return true;
  }

  async flush() {
    this.data.clear();
  }

  async close() {
    clearInterval(this.sweeper);
    if (this.saveTimer) this.save();
    this.channels.clear();
  }

  private sweep() {
    for (const k of this.data.keys()) this.live(k);
  }

  private load() {
    const file = this.options.persist?.file;
    if (!file || !existsSync(file)) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Array<[string, string, number | null]>;
      const now = Date.now();
      for (const [key, value, expiresAt] of saved) {
        if (expiresAt === null || expiresAt > now) this.data.set(key, { value, expiresAt: expiresAt ?? undefined });
      }
    } catch {
      // A damaged file only costs sign-ins; start empty.
    }
  }

  private save() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const persist = this.options.persist;
    if (!persist) return;
    const rows: Array<[string, string, number | null]> = [];
    for (const [key, e] of this.data) {
      if (persist.prefixes.some((p) => key.startsWith(p)) && this.live(key)) rows.push([key, e.value, e.expiresAt ?? null]);
    }
    mkdirSync(dirname(persist.file), { recursive: true });
    const tmp = `${persist.file}.tmp`;
    // Session tokens are stored hashed, but the file is still private to this user.
    writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600 });
    renameSync(tmp, persist.file);
  }
}
