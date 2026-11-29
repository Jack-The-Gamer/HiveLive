import { createHash } from "node:crypto";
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

export class P2pIndexError extends Error {}

function errorMessage(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // not JSON
  }
  return `The HiveLive index replied ${status}.`;
}

async function indexFetch(url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { ...(init.headers ?? {}), "user-agent": "HiveLive" },
      redirect: "manual",
    });
  } catch {
    throw new P2pIndexError("Couldn't reach the HiveLive index.");
  }
  if (res.status >= 300 && res.status < 400) {
    throw new P2pIndexError("The HiveLive index redirected. Check P2P_INDEX_URL.");
  }
  return res;
}

/** Replaces this server's listings on the shared index. An empty list withdraws them. */
export async function announceToIndex(baseUrl: string, body: P2pAnnounce, signal?: AbortSignal): Promise<void> {
  const res = await indexFetch(`${baseUrl}/api/v1/p2p/announce`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new P2pIndexError(errorMessage(await res.text().catch(() => ""), res.status));
}

export async function searchIndex(
  baseUrl: string,
  query: { q: string; type: SearchType },
  signal?: AbortSignal,
): Promise<P2pHit[]> {
  const params = new URLSearchParams({ q: query.q, type: query.type });
  const res = await indexFetch(`${baseUrl}/api/v1/p2p/search?${params}`, { method: "GET", signal });
  if (!res.ok) throw new P2pIndexError(errorMessage(await res.text().catch(() => ""), res.status));
  const parsed = p2pSearchResponseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new P2pIndexError("The HiveLive index reply wasn't a search result.");
  return parsed.data.results;
}
