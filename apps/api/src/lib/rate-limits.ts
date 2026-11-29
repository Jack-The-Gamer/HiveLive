/**
 * Per-client-IP limits for routes that cost something outside HiveLive: indexer searches (indexers ban busy
 * clients), OpenSubtitles (a daily quota), FFmpeg and torrent swarms. Generous for people, tight for scripts.
 * Seeking restarts a conversion, so starting playback sessions allows more.
 */
export const RATE_LIMITS = {
  /** Sign-in and first-run setup: password guessing. */
  auth: { max: 10, timeWindow: "15 minutes" },
  search: { max: 30, timeWindow: "1 minute" },
  addDownload: { max: 30, timeWindow: "1 minute" },
  subtitleProvider: { max: 20, timeWindow: "1 minute" },
  startPreview: { max: 10, timeWindow: "1 minute" },
  /** One DHT lookup for a release that is about to play. */
  swarmCheck: { max: 30, timeWindow: "1 minute" },
  startConversion: { max: 60, timeWindow: "1 minute" },
  /** Saving or testing a webhook. */
  webhook: { max: 10, timeWindow: "1 minute" },
  /** Uploading a plugin (unpacked and checked on the server). */
  pluginInstall: { max: 10, timeWindow: "1 minute" },
  /** "Check now" for updates (asks GitHub, which limits callers). */
  updateCheck: { max: 10, timeWindow: "1 minute" },
  /** Installing an update (downloads a whole build from GitHub). */
  updateInstall: { max: 5, timeWindow: "10 minutes" },
} as const;

export const limit = (name: keyof typeof RATE_LIMITS) => ({
  config: { rateLimit: { ...RATE_LIMITS[name], groupId: name } },
});
