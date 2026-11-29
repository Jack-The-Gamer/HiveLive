import { z } from "zod";

/**
 * Plugins (blueprint §11): folders in PLUGINS_DIR with a manifest.json and one JavaScript file. Each runs in its
 * own worker thread, in a context with no Node APIs, and can only reach the hosts it declares (plus addresses an
 * admin or user typed into its settings). Indexer and notification plugins work now; metadata plugins are
 * recognized but can't be enabled yet.
 */

export const PLUGIN_KINDS = ["indexer", "metadata", "notification"] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];
/** Kinds HiveLive can run today. */
export const SUPPORTED_PLUGIN_KINDS: readonly PluginKind[] = ["indexer", "notification"];

/** "example.com" or "*.example.com" (any subdomain, not the bare domain). */
const hostPattern = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/, "allowedHosts entries are host names like api.example.com or *.example.com");

export const pluginConfigFieldSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/),
  label: z.string().min(1).max(80),
  /** "url": its host may be contacted (and is checked like a webhook); "secret": stored encrypted, never shown again. */
  type: z.enum(["text", "secret", "url"]).default("text"),
  required: z.boolean().default(true),
  hint: z.string().max(200).optional(),
});
export type PluginConfigField = z.infer<typeof pluginConfigFieldSchema>;

export const pluginManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "id: lowercase letters, digits and dashes"),
  name: z.string().trim().min(1).max(60),
  kind: z.enum(PLUGIN_KINDS),
  version: z.string().regex(/^\d+\.\d+\.\d+([-+][\w.-]+)?$/, "version: semver, e.g. 1.0.0"),
  description: z.string().max(300).optional(),
  author: z.string().max(80).optional(),
  /** The one JavaScript file to run, relative to the plugin folder. */
  entry: z
    .string()
    .default("index.js")
    .refine((p) => /^[\w.-]+(\/[\w.-]+)*\.(c?js)$/.test(p) && !p.split("/").includes(".."), "entry: a .js file inside the plugin folder"),
  allowedHosts: z.array(hostPattern).max(20).default([]),
  /** Notification plugins: what each user fills in (indexer plugins use the indexer's address and API key). */
  configFields: z.array(pluginConfigFieldSchema).max(10).default([]),
  /** Indexer plugins: false if the source needs no API key. */
  needsApiKey: z.boolean().default(true),
});
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

export type PluginStatus = "ready" | "disabled" | "error" | "unsupported" | "invalid" | "missing";

export interface PluginView {
  id: string;
  name: string;
  kind: PluginKind;
  version: string;
  description: string | null;
  author: string | null;
  allowedHosts: string[];
  /** Indexer plugins: whether the indexer form should ask for an API key. */
  needsApiKey: boolean;
  enabled: boolean;
  /** ready: enabled and loadable; error: switched off after a problem (see error); invalid/missing: fix the folder. */
  status: PluginStatus;
  error: string | null;
  errorAt: string | null;
}

/** POST /settings/plugins: what was installed. */
export interface PluginInstallResult {
  plugin: PluginView;
  /** It replaced an installed plugin with the same id. */
  updated: boolean;
  /** It was on, and the update changed what it is or which hosts it can reach, so it's off until switched on again. */
  switchedOff: boolean;
}

/** What members see about enabled notification plugins, to fill in their own settings. */
export interface NotificationPluginView {
  id: string;
  name: string;
  description: string | null;
  configFields: PluginConfigField[];
}

export const pluginUpdateSchema = z.object({ enabled: z.boolean() });

// ---- what plugins implement (blueprint §11) ----

/** Indexer plugins' search query. */
export interface PluginSearchQuery {
  text: string;
  /** "all" | "movie" | "tv" | "anime" */
  type: string;
}

/** What an indexer plugin is configured with: the indexer's address and API key, as an admin entered them. */
export interface PluginIndexerConfig {
  baseUrl: string;
  apiKey: string;
}

/** One search result from an indexer plugin. */
export const pluginResultSchema = z.object({
  guid: z.string().min(1).max(500),
  title: z.string().min(1).max(500),
  sizeBytes: z.number().nonnegative().default(0),
  seeders: z.number().int().nonnegative().default(0),
  leechers: z.number().int().nonnegative().default(0),
  infoHash: z.string().regex(/^[a-fA-F0-9]{40}$/).optional(),
  magnetUri: z.string().startsWith("magnet:").max(5000).optional(),
  downloadUrl: z.url({ protocol: /^https?$/ }).optional(),
  publishedAt: z.string().max(40).optional(),
  categories: z.array(z.number().int()).max(20).default([]),
  sourceName: z.string().max(80).optional(),
});
export type PluginResult = z.input<typeof pluginResultSchema>;

/** What a notification plugin is asked to send. */
export interface PluginNotification {
  title: string;
  body: string | null;
  url: string | null;
}

export const INDEXER_PLUGIN_PREFIX = "plugin:";
export const isPluginType = (type: string) => type.startsWith(INDEXER_PLUGIN_PREFIX);
export const pluginIdOf = (type: string) => type.slice(INDEXER_PLUGIN_PREFIX.length);
