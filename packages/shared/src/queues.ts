/** BullMQ queue names, shared by the API (producer) and worker (consumer). */
export const QUEUES = {
  system: "system",
  organizeLibrary: "organize-library",
  enrichMetadata: "enrich-metadata",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
