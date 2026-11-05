import { MetadataError } from "./types.js";

/**
 * Spaces requests to one provider at least `minIntervalMs` apart. Requests are queued, never dropped,
 * so a burst of new library items doesn't trigger 429s (blueprint §9).
 */
export class RateLimiter {
  private chain: Promise<unknown> = Promise.resolve();
  private last = 0;

  constructor(private readonly minIntervalMs: number) {}

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(async () => {
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      return fn();
    });
    this.chain = next.catch(() => {});
    return next;
  }
}

export async function fetchJson<T>(provider: string, url: string | URL, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) });
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new MetadataError(`${provider} didn't respond in time`);
    }
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : String(err);
    throw new MetadataError(`Couldn't reach ${provider} (${cause})`);
  }
  if (res.status === 401) throw new MetadataError(`${provider} rejected the API key`);
  if (res.status === 404) throw new MetadataError(`${provider} doesn't know that title`);
  if (res.status === 429) throw new MetadataError(`${provider} is rate-limiting requests; try again shortly`);
  if (!res.ok) throw new MetadataError(`${provider} responded with HTTP ${res.status}`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new MetadataError(`${provider} sent an unreadable response`);
  }
}

/** "2010-09-27" → 2010 */
export function yearOf(date: string | null | undefined): number | null {
  const y = Number(date?.slice(0, 4));
  return Number.isInteger(y) && y > 1800 ? y : null;
}

export function stripHtml(text: string | null | undefined): string | null {
  if (!text) return null;
  const clean = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean || null;
}
