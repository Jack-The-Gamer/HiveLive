import { createHash, randomBytes } from "node:crypto";
import type { KeyValueStore } from "@hivelive/runtime";

interface SessionData {
  userId: string;
  createdAt: number;
}

/**
 * Server-side sessions in Redis, or in memory and a file in lite mode (instantly revocable, unlike JWTs).
 * Only a SHA-256 of the token is stored, so a dump can't be replayed as cookies.
 * Expiry slides forward on each use.
 */
export class SessionStore {
  constructor(
    private readonly kv: KeyValueStore,
    private readonly ttlSeconds: number,
  ) {}

  private key(token: string): string {
    return `hl:session:${createHash("sha256").update(token).digest("hex")}`;
  }

  async create(userId: string): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    const data: SessionData = { userId, createdAt: Date.now() };
    await this.kv.set(this.key(token), JSON.stringify(data), this.ttlSeconds);
    return token;
  }

  async get(token: string): Promise<SessionData | null> {
    const raw = await this.kv.touch(this.key(token), this.ttlSeconds);
    return raw ? (JSON.parse(raw) as SessionData) : null;
  }

  async destroy(token: string): Promise<void> {
    await this.kv.del(this.key(token));
  }
}
