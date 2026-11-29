import { join } from "node:path";
import { z } from "zod";
import { allowedImageHosts, providerUrls } from "@hivelive/metadata-adapters";
import { appVersion, resolveDataPath, resolveMediaRoot } from "@hivelive/shared/node";
import { RELEASE_PUBLIC_KEY } from "./lib/release-key.js";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  /** Serve the built web app from this folder too. */
  WEB_ROOT: z.string().optional(),
  SESSION_COOKIE_SECURE: z.enum(["true", "false"]).optional(),
  SESSION_TTL_DAYS: z.coerce.number().positive().default(30),
  /** Set when the API sits behind a reverse proxy (Docker setup), so client IPs come from X-Forwarded-For. */
  TRUST_PROXY: z.enum(["true", "false"]).default("false"),
  /**
   * Header a trusted proxy sets to the signed-in username (Authelia: Remote-User, Authentik:
   * X-authentik-username). Empty: password sign-in only. Honored only when TRUST_PROXY is true, and the proxy
   * must strip any value the browser sent.
   */
  AUTH_PROXY_HEADER: z
    .string()
    .trim()
    .default("")
    .refine((v) => v === "" || /^[A-Za-z0-9-]+$/.test(v), "AUTH_PROXY_HEADER must be a header name"),
  MAX_TRANSCODES: z.coerce.number().int().min(1).max(32).default(3),
  /** Video conversion on the GPU: "auto" finds one; "none" always uses the CPU; or name nvenc, qsv, vaapi, videotoolbox, amf. */
  HW_ACCEL: z.enum(["auto", "none", "nvenc", "qsv", "vaapi", "videotoolbox", "amf"]).default("auto"),
  /** VA-API render node. */
  HW_ACCEL_DEVICE: z.string().default("/dev/dri/renderD128"),
  /** Preview streams (torrents watched while downloading) allowed at once. */
  MAX_PREVIEWS: z.coerce.number().int().min(1).max(16).default(2),
  /** Port for incoming peer connections (streaming and the built-in download client); 0 picks a free one each start. */
  TORRENT_PORT: z.coerce.number().int().min(0).max(65535).optional(),
  /** The old name of TORRENT_PORT, still read. */
  PREVIEW_TORRENT_PORT: z.coerce.number().int().min(0).max(65535).default(0),
  /** "magnet-peers" turns off DHT/trackers (tests and the mock seeder). */
  PREVIEW_DISCOVERY: z.enum(["public", "magnet-peers"]).default("public"),
  /** HiveLive's address as people open it, for links in webhook messages (optional). */
  HIVELIVE_PUBLIC_URL: z.url().optional().or(z.literal("")),
  /** Allow webhooks to localhost (off: a webhook mustn't be a way to reach the server itself). */
  WEBHOOK_ALLOW_LOCALHOST: z.enum(["true", "false"]).default("false"),
  /** "false" turns update checks off for good (Settings can't turn them on). */
  UPDATE_CHECK: z.enum(["true", "false"]).default("true"),
  /** owner/name of the GitHub repository whose releases are checked (forks change it). */
  UPDATE_CHECK_REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/name").default("Jack-The-Gamer/HiveLive"),
  /** GitHub's API address (tests point it at a mock). */
  UPDATE_CHECK_API: z.url().default("https://api.github.com"),
  /** The release signing key in-app updates check downloads against (addendum 4): forks with their own releases set theirs. */
  UPDATE_PUBLIC_KEY: z.string().regex(/^[\w-]{43}$/, "an Ed25519 public key, 32 bytes in base64url").optional().or(z.literal("")),
  HIVELIVE_MASTER_KEY: z
    .string({ error: "HIVELIVE_MASTER_KEY is required" })
    .refine((v) => Buffer.from(v, "base64").length === 32, "HIVELIVE_MASTER_KEY must be 32 bytes, base64-encoded"),
});

export interface Config {
  nodeEnv: "development" | "test" | "production";
  host: string;
  port: number;
  databaseUrl: string;
  /** Built web app to serve, if any. */
  webRoot: string | null;
  sessionCookieSecure: boolean;
  sessionTtlSeconds: number;
  /** Trust X-Forwarded-For (only safe when the API isn't directly reachable). */
  trustProxy: boolean;
  /** Header carrying the proxy's username, or null when proxy sign-in is off. */
  authProxyHeader: string | null;
  /** 32-byte key for encrypting stored credentials. */
  masterKey: Buffer;
  /**
   * The library folder from the environment: MEDIA_ROOT, or the data folder's media/. Folders chosen in Settings
   * are LibraryFolder's (@hivelive/runtime); use that, not this, for where files are.
   */
  mediaRoot: string;
  /** MEDIA_ROOT is set, so Settings can't change the library folder (Docker sets it). */
  mediaRootLocked: boolean;
  /** HiveLive's data folder (DATA_DIR): a starting point in the folder browser. */
  dataDir: string;
  /** Cache folder: artwork, converted streams, extracted subtitles. */
  cacheRoot: string;
  /** Where the built-in download client saves, unless Settings names another folder. */
  downloadsRoot: string;
  /** Where cached artwork is kept. */
  imageCacheDir: string;
  /** How many FFmpeg conversions may run at once (they're CPU-heavy). */
  maxTranscodes: number;
  hwAccel: { setting: "auto" | "none" | "nvenc" | "qsv" | "vaapi" | "videotoolbox" | "amf"; device: string };
  preview: { maxSessions: number; port: number; discovery: "public" | "magnet-peers" };
  publicUrl: string | null;
  allowLocalhostWebhooks: boolean;
  /** Plugins folder (blueprint §11): one subfolder per plugin. */
  pluginsDir: string;
  /** This HiveLive's version (appVersion). */
  version: string;
  /** Checking GitHub for a newer release (addendum 2, phase D), and the key in-app updates check (addendum 4; "" = none). */
  updates: { allowed: boolean; repo: string; apiUrl: string; publicKey: string };
  /** Hosts the image cache may fetch from. */
  imageHosts: string[];
  /** Provider endpoints (overridable to point at mocks). */
  providers: ReturnType<typeof providerUrls>;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${problems}\nRun \`pnpm env:init\` to create a .env file.`);
  }
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    host: e.API_HOST,
    port: e.API_PORT,
    databaseUrl: e.DATABASE_URL,
    webRoot: e.WEB_ROOT ? resolveDataPath(e.WEB_ROOT) : null,
    // Secure cookies by default in production; plain http://localhost needs them off.
    sessionCookieSecure: e.SESSION_COOKIE_SECURE ? e.SESSION_COOKIE_SECURE === "true" : e.NODE_ENV === "production",
    sessionTtlSeconds: Math.round(e.SESSION_TTL_DAYS * 86_400),
    trustProxy: e.TRUST_PROXY === "true",
    authProxyHeader: e.TRUST_PROXY === "true" && e.AUTH_PROXY_HEADER ? e.AUTH_PROXY_HEADER : null,
    masterKey: Buffer.from(e.HIVELIVE_MASTER_KEY, "base64"),
    mediaRoot: resolveMediaRoot(env),
    mediaRootLocked: Boolean(env.MEDIA_ROOT),
    dataDir: resolveDataPath(env.DATA_DIR || "./data"),
    cacheRoot: resolveDataPath(env.CACHE_ROOT || "./data/cache"),
    downloadsRoot: resolveDataPath(env.DOWNLOADS_ROOT || "./data/downloads"),
    pluginsDir: resolveDataPath(env.PLUGINS_DIR || "./data/plugins"),
    imageCacheDir: join(resolveDataPath(env.CACHE_ROOT || "./data/cache"), "images"),
    maxTranscodes: e.MAX_TRANSCODES,
    hwAccel: { setting: e.HW_ACCEL, device: e.HW_ACCEL_DEVICE },
    preview: { maxSessions: e.MAX_PREVIEWS, port: e.TORRENT_PORT ?? e.PREVIEW_TORRENT_PORT, discovery: e.PREVIEW_DISCOVERY },
    publicUrl: e.HIVELIVE_PUBLIC_URL || null,
    allowLocalhostWebhooks: e.WEBHOOK_ALLOW_LOCALHOST === "true",
    version: appVersion(env),
    updates: { allowed: e.UPDATE_CHECK === "true", repo: e.UPDATE_CHECK_REPO, apiUrl: e.UPDATE_CHECK_API.replace(/\/+$/, ""), publicKey: e.UPDATE_PUBLIC_KEY || RELEASE_PUBLIC_KEY },
    imageHosts: allowedImageHosts(env),
    providers: providerUrls(env),
  };
}
