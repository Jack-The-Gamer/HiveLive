import { IndexerError } from "./types.js";

/** fetch with error messages a user can act on. Never includes the URL (it may contain the API key). */
export async function fetchText(url: string | URL, init: RequestInit = {}): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new IndexerError("Timed out waiting for the indexer");
    }
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : String(err);
    throw new IndexerError(`Couldn't connect (${cause})`);
  }
  const body = await res.text();
  if (res.status === 401 || res.status === 403) throw new IndexerError("The indexer rejected the API key");
  if (!res.ok) throw new IndexerError(`The indexer responded with HTTP ${res.status}`);
  return body;
}

export function infoHashFromMagnet(magnet: string | undefined): string | undefined {
  const m = magnet?.match(/xt=urn:btih:([a-z0-9]{32,40})/i);
  return m?.[1]?.toLowerCase();
}

export function toIso(date: unknown): string | undefined {
  if (typeof date !== "string" || !date) return undefined;
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function toInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
