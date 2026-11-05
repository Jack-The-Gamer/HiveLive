import type { ServerEvent } from "../downloads.js";

/** Pub/sub channel (Redis, or in-process in lite mode) the API and worker publish ServerEvents on; the API relays them to browsers. */
export const EVENTS_CHANNEL = "hl:events";

/** Anything with publish(): the runtime's key-value store. Structural so this package needs no Redis client. */
export interface EventPublisher {
  publish(channel: string, message: string): Promise<number>;
}

export async function publishEvent(events: EventPublisher, event: ServerEvent): Promise<void> {
  await events.publish(EVENTS_CHANNEL, JSON.stringify(event));
}
