/** BullMQ queue names, shared by the API (producer) and worker (consumer). */
export const QUEUES = {
  system: "system",
  organizeLibrary: "organize-library",
  enrichMetadata: "enrich-metadata",
  probeMedia: "probe-media",
  checkEpisodes: "check-episodes",
} as const;

export interface ProbeJobData {
  mediaFileId: string;
}

export interface EnrichJobData {
  libraryItemId: string;
}

/** Fetch followed shows' episode lists and notify followers of new ones. No id: every followed show. */
export interface CheckEpisodesJobData {
  libraryItemId?: string;
}

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
