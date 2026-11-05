import { createHash, randomBytes } from "node:crypto";
import type { Redis } from "ioredis";

interface SessionData {
  userId: string;
  createdAt: number;
}

/**
 * Server-side sessions in Redis (instantly revocable, unlike JWTs).
 * Only a SHA-256 of the token is stored, so a Redis dump can't be replayed as cookies.
 * Expiry slides forward on each use.
 */
export class SessionStore {
  constructor(
    private readonly redis: Redis,
    private readonly ttlSeconds: number,
  ) {}

  private key(token: string): string {
    return `hl:session:${createHash("sha256").update(token).digest("hex")}`;
  }

  async create(userId: string): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    const data: SessionData = { userId, createdAt: Date.now() };
    await this.redis.set(this.key(token), JSON.stringify(data), "EX", this.ttlSeconds);
    return token;
  }

  async get(token: string): Promise<SessionData | null> {
    const raw = await this.redis.getex(this.key(token), "EX", this.ttlSeconds);
    return raw ? (JSON.parse(raw) as SessionData) : null;
  }

  async destroy(token: string): Promise<void> {
    await this.redis.del(this.key(token));
  }
}
