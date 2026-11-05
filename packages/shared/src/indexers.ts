import { z } from "zod";
import { isPluginType } from "./plugins.js";

/**
 * jackett  – Jackett's aggregate Torznab endpoint (all configured trackers)
 * prowlarr – Prowlarr's search API (all configured indexers)
 * torznab  – any single Torznab endpoint, given as its full URL
 */
export const INDEXER_TYPES = ["jackett", "prowlarr", "torznab"] as const;
export type IndexerType = (typeof INDEXER_TYPES)[number];

/** A built-in type, or "plugin:<id>" for an indexer plugin (blueprint §11). */
export type IndexerKind = IndexerType | `plugin:${string}`;
const indexerKindSchema = z.union([
  z.enum(INDEXER_TYPES),
  z.custom<`plugin:${string}`>((v) => typeof v === "string" && /^plugin:[a-z0-9][a-z0-9-]{1,40}$/.test(v), "Unknown indexer type"),
]);

export const INDEXER_TYPE_LABELS: Record<IndexerType, string> = {
  jackett: "Jackett",
  prowlarr: "Prowlarr",
  torznab: "Torznab (generic)",
};

const baseUrlSchema = z
  .url({ protocol: /^https?$/, error: "Enter a full http:// or https:// URL" })
  .transform((u) => u.replace(/\/+$/, ""));

const indexerFields = {
  name: z.string().trim().min(1, "Give it a name").max(60, "Keep the name under 60 characters"),
  type: indexerKindSchema,
  baseUrl: baseUrlSchema,
  apiKey: z.string().trim().min(1, "Enter the API key").max(500),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(-100).max(100).default(0),
};

export const indexerInputSchema = z
  .object({ ...indexerFields, apiKey: z.string().trim().max(500).default("") })
  // Plugins may not need a key (their manifest says so; the plugin itself decides what to do without one).
  .superRefine((v, ctx) => {
    if (!v.apiKey && !isPluginType(v.type)) ctx.addIssue({ code: "custom", path: ["apiKey"], message: "Enter the API key" });
  });
export type IndexerInput = z.input<typeof indexerInputSchema>;

/** PATCH body. Omitting apiKey keeps the stored one (keys are write-only). */
export const indexerUpdateSchema = z.object({
  name: indexerFields.name.optional(),
  type: indexerFields.type.optional(),
  baseUrl: baseUrlSchema.optional(),
  apiKey: indexerFields.apiKey.optional(),
  enabled: z.boolean().optional(),
  priority: indexerFields.priority.optional(),
});
export type IndexerUpdate = z.input<typeof indexerUpdateSchema>;

export interface IndexerHealth {
  /** False while the circuit breaker is skipping this indexer after repeated failures. */
  healthy: boolean;
  lastError: string | null;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
}

/** What the API returns for a configured indexer. Never includes the API key. */
export interface IndexerView {
  id: string;
  name: string;
  type: IndexerKind;
  baseUrl: string;
  enabled: boolean;
  priority: number;
  createdAt: string;
  health: IndexerHealth;
}

export interface IndexerTestResult {
  ok: true;
  latencyMs: number;
}
