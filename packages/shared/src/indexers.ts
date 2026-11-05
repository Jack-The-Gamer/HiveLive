import { z } from "zod";

/**
 * jackett  – Jackett's aggregate Torznab endpoint (all configured trackers)
 * prowlarr – Prowlarr's search API (all configured indexers)
 * torznab  – any single Torznab endpoint, given as its full URL
 */
export const INDEXER_TYPES = ["jackett", "prowlarr", "torznab"] as const;
export type IndexerType = (typeof INDEXER_TYPES)[number];

export const INDEXER_TYPE_LABELS: Record<IndexerType, string> = {
  jackett: "Jackett",
  prowlarr: "Prowlarr",
  torznab: "Torznab (generic)",
};

const baseUrlSchema = z
  .url({ protocol: /^https?$/, error: "Enter a full http:// or https:// URL" })
  .transform((u) => u.replace(/\/+$/, ""));

export const indexerInputSchema = z.object({
  name: z.string().trim().min(1, "Give it a name").max(60, "Keep the name under 60 characters"),
  type: z.enum(INDEXER_TYPES),
  baseUrl: baseUrlSchema,
  apiKey: z.string().trim().min(1, "Enter the API key").max(500),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(-100).max(100).default(0),
});
export type IndexerInput = z.input<typeof indexerInputSchema>;

/** PATCH body. Omitting apiKey keeps the stored one (keys are write-only). */
export const indexerUpdateSchema = z.object({
  name: indexerInputSchema.shape.name.optional(),
  type: indexerInputSchema.shape.type.optional(),
  baseUrl: baseUrlSchema.optional(),
  apiKey: indexerInputSchema.shape.apiKey.optional(),
  enabled: z.boolean().optional(),
  priority: indexerInputSchema.shape.priority.optional(),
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
  type: IndexerType;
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
