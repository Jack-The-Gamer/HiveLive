import type { Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Enricher } from "@hivelive/metadata-adapters";
import type { EnrichJobData } from "@hivelive/shared";
import { publishEvent } from "@hivelive/shared/node";

/** enrich-metadata (blueprint §9): looks the item up on TMDB/AniList after it's organized. */
export function enrichProcessor(enricher: Enricher, redis: Redis) {
  return async (job: Job<EnrichJobData>) => {
    await enricher.enrich(job.data.libraryItemId);
    // Open library pages refresh to show the new poster/details.
    await publishEvent(redis, { type: "library:updated", libraryItemId: job.data.libraryItemId });
  };
}
