/** BullMQ queue names, shared by the API (producer) and worker (consumer). */
export const QUEUES = {
  system: "system",
  organizeLibrary: "organize-library",
  enrichMetadata: "enrich-metadata",
  probeMedia: "probe-media",
} as const;

export interface ProbeJobData {
  mediaFileId: string;
}

export interface EnrichJobData {
  libraryItemId: string;
}

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
