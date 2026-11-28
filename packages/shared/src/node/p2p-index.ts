import { createHash, timingSafeEqual } from "node:crypto";
import type { SearchType } from "../search.js";
import { p2pSearchResponseSchema, type P2pAnnounce, type P2pEntryDraft, type P2pHit, type P2pWireEntry } from "../p2p-index.js";

/** sha256 of the metadata that identifies a listing. Seeder count is not part of it. */
export function metadataHash(entry: P2pEntryDraft): string {
  const canonical = [
    entry.infoHash,
    entry.mediaType,
    entry.normalizedTitle,
    entry.year ?? "",
    entry.season ?? "",
    entry.episode ?? "",
    entry.quality ?? "",
    entry.language ?? "",
    entry.tmdbId ?? "",
    entry.sizeBytes,
  ].join("\n");
  return createHash("sha256").update(canonical).digest("hex");
}

export function sealP2pEntry(draft: P2pEntryDraft): P2pWireEntry {
  return { ...draft, metadataHash: metadataHash(draft) };
}

/** Compares network keys without leaking whether a prefix matched. */
export function networkKeysMatch(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export class P2pIndexError extends Error {}

function errorMessage(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // not JSON
  }
  if (status === 401 || status === 403) return "The network key was refused.";
  return `The coordinator replied ${status}.`;
}

async function coordinatorFetch(url: string, key: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { ...(init.headers ?? {}), authorization: `Bearer ${key}` },
      redirect: "manual",
    });
  } catch {
    throw new P2pIndexError("Couldn't reach the coordinator. Check the address.");
  }
  if (res.status >= 300 && res.status < 400) {
    throw new P2pIndexError("The coordinator URL redirected. Enter the address you open that HiveLive at.");
  }
  return res;
}

/** Replaces this server's listings on another HiveLive. An empty list withdraws them. */
export async function announceToCoordinator(baseUrl: string, networkKey: string, body: P2pAnnounce, signal?: AbortSignal): Promise<void> {
  const res = await coordinatorFetch(`${baseUrl}/api/v1/p2p/announce`, networkKey, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new P2pIndexError(errorMessage(await res.text().catch(() => ""), res.status));
}

export async function searchCoordinator(
  baseUrl: string,
  networkKey: string,
  query: { q: string; type: SearchType },
  signal?: AbortSignal,
): Promise<P2pHit[]> {
  const params = new URLSearchParams({ q: query.q, type: query.type });
  const res = await coordinatorFetch(`${baseUrl}/api/v1/p2p/search?${params}`, networkKey, { method: "GET", signal });
  if (!res.ok) throw new P2pIndexError(errorMessage(await res.text().catch(() => ""), res.status));
  const parsed = p2pSearchResponseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new P2pIndexError("The coordinator's reply wasn't a P2P index search result.");
  return parsed.data.results;
}
