import type { IndexerType } from "@hivelive/shared";
import { prowlarrAdapter } from "./prowlarr.js";
import { jackettAdapter, torznabAdapter } from "./torznab.js";
import type { IndexerAdapter } from "./types.js";

export * from "./types.js";
export { parseTorznab, TorznabAdapter } from "./torznab.js";
export { mapProwlarrRelease } from "./prowlarr.js";

export const builtInAdapters: Record<IndexerType, IndexerAdapter> = {
  jackett: jackettAdapter,
  prowlarr: prowlarrAdapter,
  torznab: torznabAdapter,
};
