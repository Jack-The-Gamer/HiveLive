import { access, constants, mkdir } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { FastifyBaseLogger } from "fastify";
import type { JobQueue, KeyValueStore } from "@hivelive/runtime";
import { downloadViewInclude, toDownloadView, type DownloadClientConfig, type PrismaClient } from "@hivelive/db";
import { publishEvent, type SecretBox } from "@hivelive/shared/node";
import {
  BuiltinUnavailableError,
  createTorrentClient,
  infoHashFromMagnet,
  resolveClient,
  TorrentClientError,
  type BuiltinClient,
  type TorrentClient,
} from "@hivelive/torrent-clients";
import type {
  DownloadClientSettingsView,
  DownloadClientTestResult,
  DownloadClientView,
  DownloadView,
  ServerEvent,
} from "@hivelive/shared";
import { DOWNLOAD_CLIENT_TYPES, downloadClientInputSchema, type DownloadClientType, type PublicUser } from "@hivelive/shared";
import type { z } from "zod";
import { HttpError } from "../lib/errors.js";
import type { IndexerService, StoredResult } from "./indexer-service.js";

type ClientInput = z.output<typeof downloadClientInputSchema>;
/** Who's asking: the signed-in user. */
type Actor = Pick<PublicUser, "id" | "role">;

export interface DownloadServiceDeps {
  prisma: PrismaClient;
  kv: KeyValueStore;
  secrets: SecretBox;
  indexers: IndexerService;
  log: FastifyBaseLogger;
  /** organize-library queue (the worker consumes it). */
  organizeQueue: Pick<JobQueue<{ downloadJobId: string }>, "add">;
  /** This process's built-in download client; null when the API runs on its own (--role api). */
  builtin: BuiltinClient | null;
  /** Where the built-in client saves unless Settings names a folder. */
  downloadsRoot: string;
}

/** Turns download-client failures into a 502 whose message the user can act on. */
async function viaClient<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof BuiltinUnavailableError) throw new HttpError(409, "BUILTIN_CLIENT_UNAVAILABLE", err.message);
    if (err instanceof TorrentClientError) throw new HttpError(502, "DOWNLOAD_CLIENT_ERROR", err.message);
    throw err;
  }
}

export class DownloadService {
  private cachedClient: { key: string; client: TorrentClient | null } | null = null;

  constructor(private readonly deps: DownloadServiceDeps) {}

  private publish(event: ServerEvent): Promise<void> {
    return publishEvent(this.deps.kv, event);
  }

  // ---- client settings ----

  getConfig(): Promise<DownloadClientConfig | null> {
    return this.deps.prisma.downloadClientConfig.findFirst({ where: { isDefault: true } });
  }

  toClientView(c: DownloadClientConfig): DownloadClientView {
    const type = (DOWNLOAD_CLIENT_TYPES as readonly string[]).includes(c.type) ? (c.type as DownloadClientType) : "qbittorrent";
    return {
      type,
      baseUrl: c.baseUrl,
      username: c.usernameEnc ? this.deps.secrets.decrypt(c.usernameEnc) : null,
      hasPassword: c.passwordEnc !== null,
      savePath: c.savePath,
      remotePath: c.remotePath,
      localPath: c.localPath,
      downloadLimitKib: c.downloadLimitKib,
      uploadLimitKib: c.uploadLimitKib,
      seedRatio: c.seedRatio,
      seedHours: c.seedHours,
      maxActive: c.maxActive,
      mapPort: c.mapPort,
    };
  }

  async settingsView(): Promise<DownloadClientSettingsView> {
    const config = await this.getConfig();
    return {
      client: config ? this.toClientView(config) : null,
      builtin: { available: this.deps.builtin !== null, defaultSavePath: this.deps.downloadsRoot },
    };
  }

  /** Whether downloads can be added: a client is saved, or the built-in one is there to fall back on. */
  async hasClient(): Promise<boolean> {
    return (await this.getConfig()) !== null || this.deps.builtin !== null;
  }

  /** Where the built-in client saves: the folder from Settings, or the downloads folder. */
  private builtinSavePath(config: DownloadClientConfig | null): string {
    return (config?.type === "builtin" && config.savePath) || this.deps.downloadsRoot;
  }

  /** The built-in client's download folder, or null when qBittorrent or Transmission downloads. */
  async builtinDownloadsPath(): Promise<string | null> {
    const config = await this.getConfig();
    return config && config.type !== "builtin" ? null : this.builtinSavePath(config);
  }

  /** Points the built-in client at another folder, keeping its speed limits (first run's library step). */
  async setBuiltinDownloadsPath(path: string): Promise<void> {
    const config = await this.getConfig();
    if (config && config.type !== "builtin") {
      throw new HttpError(409, "EXTERNAL_DOWNLOAD_CLIENT", "Another download client is in use; set its folder in that client.");
    }
    await this.saveBuiltin(
      {
        type: "builtin",
        savePath: path,
        downloadLimitKib: config?.downloadLimitKib ?? null,
        uploadLimitKib: config?.uploadLimitKib ?? null,
        seedRatio: config?.seedRatio ?? undefined,
        seedHours: config?.seedHours ?? undefined,
        maxActive: config?.maxActive ?? undefined,
        mapPort: config?.mapPort ?? false,
      } as ClientInput,
      config,
    );
  }

  /** password: undefined keeps the stored one, "" clears it. */
  private sealedPassword(input: ClientInput, existing: DownloadClientConfig | null): string | null {
    if (input.password === undefined) return existing?.passwordEnc ?? null;
    return input.password ? this.deps.secrets.encrypt(input.password) : null;
  }

  async saveConfig(input: ClientInput): Promise<DownloadClientView> {
    const existing = await this.getConfig();
    if (input.type === "builtin") return this.saveBuiltin(input, existing);
    const data = {
      type: input.type,
      baseUrl: input.baseUrl ?? "",
      usernameEnc: input.username ? this.deps.secrets.encrypt(input.username) : null,
      passwordEnc: this.sealedPassword(input, existing),
      savePath: input.savePath || null,
      // A mapping only makes sense with both halves.
      remotePath: input.remotePath && input.localPath ? input.remotePath : null,
      localPath: input.remotePath && input.localPath ? input.localPath : null,
      downloadLimitKib: null,
      uploadLimitKib: null,
      seedRatio: null,
      seedHours: null,
      maxActive: null,
      mapPort: false,
      isDefault: true,
    };
    const saved = existing
      ? await this.deps.prisma.downloadClientConfig.update({ where: { id: existing.id }, data })
      : await this.deps.prisma.downloadClientConfig.create({ data });
    this.cachedClient = null;
    return this.toClientView(saved);
  }

  private async saveBuiltin(input: ClientInput, existing: DownloadClientConfig | null): Promise<DownloadClientView> {
    const data = {
      type: "builtin",
      baseUrl: "",
      usernameEnc: null,
      passwordEnc: null,
      savePath: input.savePath || null,
      remotePath: null,
      localPath: null,
      downloadLimitKib: input.downloadLimitKib || null,
      uploadLimitKib: input.uploadLimitKib || null,
      seedRatio: input.seedRatio || null,
      seedHours: input.seedHours || null,
      maxActive: input.maxActive || null,
      mapPort: input.mapPort === true,
      isDefault: true,
    };
    const saved = existing
      ? await this.deps.prisma.downloadClientConfig.update({ where: { id: existing.id }, data })
      : await this.deps.prisma.downloadClientConfig.create({ data });
    this.cachedClient = null;
    this.deps.builtin?.configure({ downloadLimitKib: saved.downloadLimitKib, uploadLimitKib: saved.uploadLimitKib });
    void this.deps.builtin?.engine.setMapPort(saved.mapPort).catch(() => {});
    return this.toClientView(saved);
  }

  async deleteConfig(): Promise<void> {
    await this.deps.prisma.downloadClientConfig.deleteMany({});
    this.cachedClient = null;
    // Back to the built-in client's defaults: no limits.
    this.deps.builtin?.configure({ downloadLimitKib: null, uploadLimitKib: null });
  }

  /** Tests unsaved settings. An omitted password falls back to the stored one, so editing doesn't require re-typing it. */
  async testConfig(input: ClientInput): Promise<DownloadClientTestResult> {
    if (input.type === "builtin") return this.testBuiltin(input.savePath || this.deps.downloadsRoot);
    const existing = await this.getConfig();
    const sealed = this.sealedPassword(input, existing);
    const client = createTorrentClient(input.type, {
      baseUrl: input.baseUrl ?? "",
      username: input.username || null,
      password: sealed ? this.deps.secrets.decrypt(sealed) : null,
    });
    try {
      return { ok: true, ...(await client.test()) };
    } catch (err) {
      if (err instanceof TorrentClientError) throw new HttpError(400, "DOWNLOAD_CLIENT_UNREACHABLE", err.message);
      throw err;
    }
  }

  /** The built-in client is there, and can write to the folder. */
  private async testBuiltin(folder: string): Promise<DownloadClientTestResult> {
    if (!this.deps.builtin) throw new HttpError(400, "BUILTIN_CLIENT_UNAVAILABLE", new BuiltinUnavailableError().message);
    if (!isAbsolute(folder)) throw new HttpError(400, "DOWNLOAD_CLIENT_UNREACHABLE", "Enter a full folder path.");
    try {
      await mkdir(folder, { recursive: true });
      await access(folder, constants.W_OK);
    } catch {
      throw new HttpError(400, "DOWNLOAD_CLIENT_UNREACHABLE", `HiveLive can't write to ${folder}.`);
    }
    return { ok: true, ...(await this.deps.builtin.test()) };
  }

  /** The saved client, or the built-in one when none is saved. */
  private async client(): Promise<TorrentClient> {
    const config = await this.getConfig();
    const key = config ? `${config.id}:${config.updatedAt.getTime()}` : "none";
    if (this.cachedClient?.key !== key) {
      const client = await viaClient(async () => resolveClient(config, (s) => this.deps.secrets.decrypt(s), this.deps.builtin));
      this.cachedClient = { key, client };
    }
    if (!this.cachedClient.client) {
      throw new HttpError(409, "NO_DOWNLOAD_CLIENT", "No download client is set up yet. An admin can add qBittorrent or Transmission in Settings.");
    }
    return this.cachedClient.client;
  }

  // ---- downloads ----

  private async view(id: string): Promise<DownloadView> {
    const job = await this.deps.prisma.downloadJob.findUniqueOrThrow({ where: { id }, include: downloadViewInclude });
    return toDownloadView(job);
  }

  private async findOr404(id: string) {
    const job = await this.deps.prisma.downloadJob.findUnique({ where: { id } });
    if (!job) throw new HttpError(404, "NOT_FOUND", "That download doesn't exist");
    return job;
  }

  /** Everyone sees every download; only the person who added one, or an admin, can change or remove it. */
  private async findManageable(id: string, by: Actor) {
    const job = await this.findOr404(id);
    if (by.role !== "ADMIN" && job.userId !== by.id) {
      throw new HttpError(403, "NOT_YOUR_DOWNLOAD", "Only the person who added this download, or an admin, can change it");
    }
    return job;
  }

  async list(): Promise<DownloadView[]> {
    const jobs = await this.deps.prisma.downloadJob.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
      include: downloadViewInclude,
    });
    return jobs.map(toDownloadView);
  }

  async add(userId: string, resultId: string): Promise<DownloadView> {
    const result = await this.deps.indexers.getStoredResult(resultId);
    if (!result) throw new HttpError(410, "RESULT_EXPIRED", "This search result has expired. Search again.");
    return this.addResult(userId, result);
  }

  /** Sends a search result to the download client (also used by "Add to library" from a preview). */
  async addResult(userId: string, result: StoredResult): Promise<DownloadView> {
    const { prisma, secrets } = this.deps;

    const source = result.magnetUri ?? result.downloadUrl;
    if (!source) throw new HttpError(422, "NO_SOURCE", "This result has no magnet or torrent link");
    const infoHash = result.infoHash ?? (result.magnetUri ? infoHashFromMagnet(result.magnetUri) : null);

    if (infoHash) {
      const duplicate = await prisma.downloadJob.findFirst({ where: { infoHash, status: { not: "FAILED" } } });
      if (duplicate) throw new HttpError(409, "ALREADY_DOWNLOADING", "This torrent is already in Downloads");
    }

    const client = await this.client();
    const config = await this.getConfig();
    const savePath = !config || config.type === "builtin" ? this.builtinSavePath(config) : config.savePath;
    const job = await prisma.downloadJob.create({
      data: {
        userId,
        title: result.title,
        source: secrets.encrypt(source),
        infoHash,
        // For magnets the hash is the client's id. For .torrent URLs the worker looks it up by tag,
        // since the client's hash (from the actual file) is the one that counts.
        clientJobId: result.magnetUri ? infoHash : null,
        sizeBytes: result.sizeBytes ? BigInt(result.sizeBytes) : null,
        indexerName: result.indexerName,
      },
    });

    try {
      // The per-job tag lets the worker find torrents added by .torrent URL, whose hash we don't know yet.
      await viaClient(() => client.add({ source, tags: ["hivelive", `hivelive-${job.id}`], savePath }));
    } catch (err) {
      await prisma.downloadJob.delete({ where: { id: job.id } });
      throw err;
    }

    const view = await this.view(job.id);
    await this.publish({ type: "download:updated", download: view });
    return view;
  }

  async pause(id: string, by: Actor): Promise<DownloadView> {
    const job = await this.findManageable(id, by);
    if (!job.clientJobId || !["QUEUED", "DOWNLOADING"].includes(job.status)) {
      throw new HttpError(409, "CANNOT_PAUSE", "Only active downloads can be paused");
    }
    const client = await this.client();
    await viaClient(() => client.pause([job.clientJobId!]));
    await this.deps.prisma.downloadJob.update({ where: { id }, data: { status: "PAUSED", downloadSpeed: null, eta: null } });
    const view = await this.view(id);
    await this.publish({ type: "download:updated", download: view });
    return view;
  }

  async resume(id: string, by: Actor): Promise<DownloadView> {
    const job = await this.findManageable(id, by);
    if (!job.clientJobId || job.status !== "PAUSED") {
      throw new HttpError(409, "CANNOT_RESUME", "Only paused downloads can be resumed");
    }
    const client = await this.client();
    await viaClient(() => client.resume([job.clientJobId!]));
    // The worker refines this (e.g. to QUEUED) on its next sync.
    await this.deps.prisma.downloadJob.update({ where: { id }, data: { status: "DOWNLOADING" } });
    const view = await this.view(id);
    await this.publish({ type: "download:updated", download: view });
    return view;
  }

  /** Re-runs organizing for a finished download, e.g. after fixing a path mapping. */
  async organize(id: string, by: Actor): Promise<DownloadView> {
    const job = await this.findManageable(id, by);
    if (job.progress < 1 || !job.downloadedPath || !["SEEDING", "FAILED", "COMPLETE"].includes(job.status)) {
      throw new HttpError(409, "NOT_FINISHED", "Only finished downloads can be organized");
    }
    await this.deps.prisma.downloadJob.update({ where: { id }, data: { status: "ORGANIZING", errorMessage: null } });
    await this.deps.organizeQueue.add("organize", { downloadJobId: id });
    const view = await this.view(id);
    await this.publish({ type: "download:updated", download: view });
    return view;
  }

  async remove(id: string, deleteFiles: boolean, by: Actor): Promise<void> {
    const job = await this.findManageable(id, by);
    // With no client configured any more, just forget the job.
    if (job.clientJobId && (await this.hasClient())) {
      const client = await this.client();
      await viaClient(() => client.remove([job.clientJobId!], deleteFiles));
    }
    await this.deps.prisma.downloadJob.delete({ where: { id } });
    await this.publish({ type: "download:removed", id });
  }
}
