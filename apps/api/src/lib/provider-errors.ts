import { MetadataError, NO_OPENSUBTITLES_KEY, NO_TMDB_KEY } from "@hivelive/metadata-adapters";
import { HttpError } from "./errors.js";

/** Runs a provider call (TMDB, AniList, OpenSubtitles), mapping its failures to HTTP errors a user can act on. */
export async function viaProvider<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof MetadataError)) throw err;
    if (err.message === NO_TMDB_KEY) throw new HttpError(409, "NO_TMDB_KEY", err.message);
    if (err.message === NO_OPENSUBTITLES_KEY) throw new HttpError(409, "NO_OPENSUBTITLES_KEY", err.message);
    if (/isn't in the library/.test(err.message)) throw new HttpError(404, "NOT_FOUND", err.message);
    if (/rejected|Enter your/.test(err.message)) throw new HttpError(400, "PROVIDER_REJECTED", err.message);
    throw new HttpError(502, "METADATA_PROVIDER_ERROR", err.message);
  }
}
