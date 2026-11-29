import { createHash } from "node:crypto";
import type { P2pEntryDraft, P2pWireEntry } from "../p2p-index.js";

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
