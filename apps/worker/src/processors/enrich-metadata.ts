import type { Job } from "bullmq";
import type { Redis } from "ioredis";
import { MetadataError, type Enricher, type SubtitleService } from "@hivelive/metadata-adapters";
import type { EnrichJobData } from "@hivelive/shared";
import { publishEvent } from "@hivelive/shared/node";

/**
 * enrich-metadata (blueprint §9): looks the item up on TMDB/AniList after it's organized, then (if enabled)
 * fetches subtitles. Subtitles come second because the TMDB id makes OpenSubtitles searches far better.
 */
export function enrichProcessor(
  enricher: Enricher,
  redis: Redis,
  subtitles?: SubtitleService,
  log: Pick<Console, "info" | "warn"> = console,
) {
  return async (job: Job<EnrichJobData>) => {
    const { libraryItemId } = job.data;
    await enricher.enrich(libraryItemId);
    if (subtitles) {
      try {
        const fetched = await subtitles.autoFetch(libraryItemId);
        if (fetched) log.info(`Downloaded ${fetched} subtitle file(s) for ${libraryItemId}`);
      } catch (err) {
        if (!(err instanceof MetadataError)) throw err;
        log.warn(`Automatic subtitles skipped: ${err.message}`); // e.g. daily limit reached
      }
    }
    // Open library pages refresh to show the new poster/details.
    await publishEvent(redis, { type: "library:updated", libraryItemId });
  };
}
