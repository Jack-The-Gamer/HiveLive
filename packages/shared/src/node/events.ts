import type { ServerEvent } from "../downloads.js";

/** Redis pub/sub channel the API and worker publish ServerEvents on; the API relays them to browsers. */
export const EVENTS_CHANNEL = "hl:events";

/** Structural so this package doesn't depend on ioredis. */
interface Publisher {
  publish(channel: string, message: string): Promise<number>;
}

export async function publishEvent(redis: Publisher, event: ServerEvent): Promise<void> {
  await redis.publish(EVENTS_CHANNEL, JSON.stringify(event));
}
