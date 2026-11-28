import type { ServerEvent } from "../downloads.js";

/** Pub/sub channel (the runtime's key-value store) the API and worker publish ServerEvents on; the API relays them to browsers. */
export const EVENTS_CHANNEL = "hl:events";

/** Anything with publish(): the runtime's key-value store. Structural so this package needn't depend on it. */
export interface EventPublisher {
  publish(channel: string, message: string): Promise<number>;
}

export async function publishEvent(events: EventPublisher, event: ServerEvent): Promise<void> {
  await events.publish(EVENTS_CHANNEL, JSON.stringify(event));
}
