import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { LibraryFolder, type JobBackend, type KeyValueStore } from "@hivelive/runtime";
import type { PrismaClient } from "@hivelive/db";
import { API_PREFIX, QUEUES, type CheckEpisodesJobData, type EnrichJobData, type ProbeJobData } from "@hivelive/shared";
import { SecretBox } from "@hivelive/shared/node";
import { createAuthGuards } from "./auth/guard.js";
import { SessionStore } from "./auth/session-store.js";
import type { Config } from "./config.js";
import { registerErrorHandling } from "./lib/errors.js";
import { kvRateLimitStore } from "./lib/rate-limit-store.js";
import { registerOriginCheck } from "./lib/origin.js";
import { attachRealtime } from "./realtime.js";
import { serveWeb } from "./web.js";
import { authRoutes } from "./routes/auth.js";
import { downloadRoutes } from "./routes/downloads.js";
import { healthRoutes } from "./routes/health.js";
import { libraryRoutes, streamRoutes } from "./routes/library.js";
import { searchRoutes } from "./routes/search.js";
import { downloadClientSettingsRoutes } from "./routes/settings-download-client.js";
import { indexerSettingsRoutes } from "./routes/settings-indexers.js";
import { DownloadService } from "./services/download-service.js";
import { IndexerService, type IndexerServiceDeps } from "./services/indexer-service.js";
import { createSubtitleService, type SubtitleService } from "@hivelive/metadata-adapters";
import { discoverRoutes } from "./routes/discover.js";
import { subtitleRoutes, subtitleSettingsRoutes, subtitleStreamRoutes } from "./routes/subtitles.js";
import { DiscoverService } from "./services/discover-service.js";
import { ImageCache } from "./services/image-cache.js";
import { PlaybackService } from "./services/playback-service.js";
import { TranscodeManager } from "./services/transcode-manager.js";
import { Hardware } from "./services/hardware.js";
import { playbackSettingsRoutes } from "./routes/settings-playback.js";
import { playbackRoutes } from "./routes/playback.js";
import { previewRoutes, previewSettingsRoutes } from "./routes/preview.js";
import { PreviewService } from "./services/preview-service.js";
import { TrackingService } from "./services/tracking-service.js";
import { watchRoutes } from "./routes/watch.js";
import { notificationRoutes } from "./routes/notifications.js";
import { NotificationService } from "./services/notification-service.js";
import { PluginManager, prismaPluginStore } from "@hivelive/plugins";
import { notificationPluginRoutes, pluginSettingsRoutes } from "./routes/settings-plugins.js";
import { EngineProcess } from "@hivelive/torrent-clients/engine";
import type { BuiltinClient } from "@hivelive/torrent-clients";
import { join } from "node:path";
import { LibraryService } from "./services/library-service.js";
import { MetadataService } from "./services/metadata-service.js";
import { imageRoutes } from "./routes/images.js";
import { metadataSettingsRoutes } from "./routes/settings-metadata.js";
import { P2pIndexService } from "./services/p2p-index-service.js";
import { p2pSettingsRoutes } from "./routes/p2p-index.js";
import { librarySettingsRoutes } from "./routes/settings-library.js";
import { updateSettingsRoutes } from "./routes/settings-updates.js";
import { userSettingsRoutes } from "./routes/settings-users.js";
import { LibraryFolderService } from "./services/library-folder-service.js";
import { NetworkService } from "./services/network-service.js";
import { UpdateService, type UpdateInstaller } from "./services/update-service.js";

export type { UpdateInstaller } from "./services/update-service.js";

export interface AppDeps {
  config: Config;
  prisma: PrismaClient;
  /** Sessions, caches and realtime events. */
  kv: KeyValueStore;
  /** Queues for the worker's jobs. The caller closes both. */
  jobs: JobBackend;
  /**
   * The torrent engine and built-in download client, shared with the worker when both run in this process
   * (the caller closes the engine). Without it, the API makes an engine for streaming only, and the built-in
   * client is unavailable. buildApp gives the engine the saved network connection (NetworkService.init).
   */
  torrents?: { engine: EngineProcess; builtin: BuiltinClient };
  /**
   * The library folder, shared with the worker when both run in this process (the caller closes it). Without it,
   * the API loads its own.
   */
  libraryFolder?: LibraryFolder;
  /**
   * How this install applies an update (addendum 4; apps/server's updater). Without it, Settings → Updates only
   * says how to update.
   */
  updateInstaller?: UpdateInstaller;
  /** Test hook: swap indexer adapters or timeouts. */
  indexerOptions?: Pick<IndexerServiceDeps, "adapters" | "timeoutMs">;
  /** Test hook: told about every route as it's registered (the route-guard test checks each one). */
  onRoute?: (route: { method: string | string[]; url: string }) => void;
}

/** Everything a route plugin can use, passed in as plugin options. */
export interface RouteDeps extends AppDeps {
  sessions: SessionStore;
  guards: ReturnType<typeof createAuthGuards>;
  secrets: SecretBox;
  indexers: IndexerService;
  downloads: DownloadService;
  library: LibraryService;
  metadata: MetadataService;
  images: ImageCache;
  discover: DiscoverService;
  subtitles: SubtitleService;
  playback: PlaybackService;
  transcodes: TranscodeManager;
  previews: PreviewService;
  network: NetworkService;
  libraryFolder: LibraryFolder;
  libraryFolders: LibraryFolderService;
  tracking: TrackingService;
  notifications: NotificationService;
  plugins: PluginManager;
  p2p: P2pIndexService;
  updates: UpdateService;
}

function loggerFor(env: Config["nodeEnv"]) {
  if (env === "test") return false;
  if (env === "development") return { transport: { target: "pino-pretty", options: { ignore: "pid,hostname" } } };
  return true;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // Behind a proxy, rate limits must key on the real client IP, not the proxy's.
  const app = Fastify({ logger: loggerFor(deps.config.nodeEnv), trustProxy: deps.config.trustProxy });

  if (deps.onRoute) app.addHook("onRoute", (r) => deps.onRoute!({ method: r.method, url: r.url }));
  registerErrorHandling(app, deps.config.webRoot ? await serveWeb(app, deps.config.webRoot) : undefined);
  app.decorateRequest("user", null);

  registerOriginCheck(app, { trustProxy: deps.config.trustProxy, publicUrl: deps.config.publicUrl });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false, // opt-in per route
    store: kvRateLimitStore(deps.kv, "hl:ratelimit:"),
    nameSpace: "hl:ratelimit:",
    errorResponseBuilder: (_req, ctx) => ({
      statusCode: 429,
      code: "RATE_LIMITED",
      message: `Too many attempts. Try again in ${ctx.after}.`,
    }),
  });

  const sessions = new SessionStore(deps.kv, deps.config.sessionTtlSeconds);
  const plugins = new PluginManager({
    dir: deps.config.pluginsDir,
    store: prismaPluginStore(deps.prisma),
    allowLocalhost: deps.config.allowLocalhostWebhooks,
    log: { info: (m) => app.log.info(m), warn: (m) => app.log.warn(m) },
  });
  app.addHook("onClose", () => plugins.close());
  const secrets = new SecretBox(deps.config.masterKey);
  const p2p = new P2pIndexService({ prisma: deps.prisma, kv: deps.kv, jobs: deps.jobs, log: app.log });
  const indexers = new IndexerService({
    prisma: deps.prisma,
    kv: deps.kv,
    secrets,
    log: app.log,
    plugins,
    ...deps.indexerOptions,
    p2p,
  });
  const organizeQueue = deps.jobs.queue<{ downloadJobId: string }>(QUEUES.organizeLibrary);
  const downloads = new DownloadService({
    prisma: deps.prisma,
    kv: deps.kv,
    secrets,
    indexers,
    log: app.log,
    organizeQueue,
    builtin: deps.torrents?.builtin ?? null,
    downloadsRoot: deps.config.downloadsRoot,
  });
  const libraryFolder =
    deps.libraryFolder ??
    (await LibraryFolder.load({
      prisma: deps.prisma,
      kv: deps.kv,
      defaultPath: deps.config.mediaRoot,
      lockedBy: deps.config.mediaRootLocked ? "MEDIA_ROOT" : null,
    }));
  if (!deps.libraryFolder) app.addHook("onClose", () => libraryFolder.close());
  const subtitles = createSubtitleService({
    prisma: deps.prisma,
    secrets,
    library: libraryFolder,
    apiUrl: deps.config.providers.openSubtitlesApi,
  });
  const probeQueue = deps.jobs.queue<ProbeJobData>(QUEUES.probeMedia);
  const hardware = new Hardware({ ...deps.config.hwAccel, log: app.log });
  if (deps.config.nodeEnv !== "test") hardware.warmUp();
  const playback = new PlaybackService({ prisma: deps.prisma, probeQueue, hardware });
  const transcodes = new TranscodeManager({ cacheRoot: deps.config.cacheRoot, maxSessions: deps.config.maxTranscodes, log: app.log, hardware });
  app.addHook("onClose", () => transcodes.closeAll());
  const engine =
    deps.torrents?.engine ??
    new EngineProcess({
      previewRoot: join(deps.config.cacheRoot, "preview"),
      port: deps.config.preview.port,
      discovery: deps.config.preview.discovery,
      log: (m) => app.log.warn(m),
    });
  // Torrent traffic on the chosen connection only (addendum 3), from the engine's first start.
  const network = new NetworkService({ prisma: deps.prisma, engine });
  await network.init();
  const previews = new PreviewService({
    prisma: deps.prisma,
    engine,
    ownsEngine: !deps.torrents,
    indexers,
    downloads,
    playback,
    transcodes,
    maxSessions: deps.config.preview.maxSessions,
    log: app.log,
  });
  // Before the transcodes close (hooks run in reverse order of registration).
  app.addHook("onClose", () => previews.shutdown());
  const tracking = new TrackingService({ prisma: deps.prisma, kv: deps.kv });
  const checkQueue = deps.jobs.queue<CheckEpisodesJobData>(QUEUES.checkEpisodes);
  const notifications = new NotificationService({
    prisma: deps.prisma,
    secrets,
    checkQueue,
    allowLocalhostWebhooks: deps.config.allowLocalhostWebhooks,
    publicUrl: deps.config.publicUrl,
    plugins,
  });
  const library = new LibraryService({ prisma: deps.prisma, library: libraryFolder, subtitles, playback, tracking });
  const enrichQueue = deps.jobs.queue<EnrichJobData>(QUEUES.enrichMetadata);
  const metadata = new MetadataService({
    prisma: deps.prisma,
    secrets,
    providers: deps.config.providers,
    enrichQueue,
    log: { info: (m) => app.log.info(m), warn: (m) => app.log.warn(m) },
  });
  const routeDeps: RouteDeps = {
    ...deps,
    sessions,
    guards: createAuthGuards(deps.prisma, sessions),
    secrets,
    indexers,
    downloads,
    library,
    metadata,
    images: new ImageCache(deps.config.imageCacheDir, deps.config.imageHosts),
    discover: new DiscoverService({ prisma: deps.prisma, kv: deps.kv, metadata }),
    subtitles,
    playback,
    transcodes,
    previews,
    network,
    libraryFolder,
    libraryFolders: new LibraryFolderService({ folder: libraryFolder, downloads, dataDir: deps.config.dataDir }),
    tracking,
    notifications,
    plugins,
    p2p,
    updates: new UpdateService({
      prisma: deps.prisma,
      kv: deps.kv,
      version: deps.config.version,
      updates: deps.config.updates,
      downloadDir: join(deps.config.dataDir, "updates"),
      installer: deps.updateInstaller,
    }),
  };

  await app.register(healthRoutes, { ...routeDeps, prefix: API_PREFIX });
  await app.register(authRoutes, { ...routeDeps, prefix: `${API_PREFIX}/auth` });
  await app.register(searchRoutes, { ...routeDeps, prefix: `${API_PREFIX}/search` });
  await app.register(downloadRoutes, { ...routeDeps, prefix: `${API_PREFIX}/downloads` });
  await app.register(libraryRoutes, { ...routeDeps, prefix: `${API_PREFIX}/library` });
  await app.register(subtitleRoutes, { ...routeDeps, prefix: `${API_PREFIX}/library/files` });
  await app.register(streamRoutes, { ...routeDeps, prefix: `${API_PREFIX}/stream` });
  await app.register(playbackRoutes, { ...routeDeps, prefix: `${API_PREFIX}/stream` });
  await app.register(previewRoutes, { ...routeDeps, prefix: `${API_PREFIX}/stream/preview` });
  await app.register(previewSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/preview` });
  await app.register(subtitleStreamRoutes, { ...routeDeps, prefix: `${API_PREFIX}/stream` });
  await app.register(subtitleSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/subtitles` });
  await app.register(indexerSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/indexers` });
  await app.register(p2pSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/p2p-index` });
  await app.register(updateSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/updates` });
  await app.register(userSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/users` });
  await app.register(librarySettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/library` });
  await app.register(downloadClientSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/download-client` });
  await app.register(metadataSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/metadata` });
  await app.register(imageRoutes, { ...routeDeps, prefix: `${API_PREFIX}/images` });
  await app.register(discoverRoutes, { ...routeDeps, prefix: `${API_PREFIX}/discover` });
  await app.register(watchRoutes, { ...routeDeps, prefix: `${API_PREFIX}/watch` });
  await app.register(notificationRoutes, { ...routeDeps, prefix: `${API_PREFIX}/notifications` });
  await app.register(notificationPluginRoutes, { ...routeDeps, prefix: `${API_PREFIX}/notifications/plugins` });
  await app.register(pluginSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/plugins` });
  await app.register(playbackSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/playback` });

  await attachRealtime(app, { kv: deps.kv, sessions, trustProxy: deps.config.trustProxy, publicUrl: deps.config.publicUrl });

  // What an earlier update left in DATA_DIR/updates, once the process that applied it has surely exited.
  const updateCleanup = setTimeout(() => void routeDeps.updates.cleanUp(), 10 * 60_000).unref();
  app.addHook("onClose", () => clearTimeout(updateCleanup));

  return app;
}
