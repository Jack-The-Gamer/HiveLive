import type { FastifyRateLimitOptions, FastifyRateLimitStore, FastifyRateLimitStoreCtor } from "@fastify/rate-limit";
import type { KeyValueStore } from "@hivelive/runtime";

/**
 * Login rate limits kept in the key-value store, for lite mode (no Redis): fixed windows counted with an atomic
 * incr, so parallel attempts can't slip past the limit. With Redis, the plugin's own Redis store is used instead.
 */
export function kvRateLimitStore(kv: KeyValueStore, nameSpace: string): FastifyRateLimitStoreCtor {
  class KvRateLimitStore implements FastifyRateLimitStore {
    constructor(_options?: FastifyRateLimitOptions) {}

    // The plugin also passes the window length (ms); its published types leave it out.
    incr(key: string, callback: (error: Error | null, result?: { current: number; ttl: number }) => void, timeWindow = 60_000): void {
      const now = Date.now();
      const window = Math.floor(now / timeWindow);
      const ttl = (window + 1) * timeWindow - now;
      kv.incr(`${nameSpace}${key}:${window}`, Math.ceil(ttl / 1000)).then(
        (current) => callback(null, { current, ttl }),
        (err: Error) => callback(err),
      );
    }

    child(): FastifyRateLimitStore {
      return new KvRateLimitStore();
    }
  }
  return KvRateLimitStore;
}
