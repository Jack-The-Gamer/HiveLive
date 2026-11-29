import { createHash, createPublicKey, verify } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Prisma, PrismaClient } from "@hivelive/db";
import type { KeyValueStore } from "@hivelive/runtime";
import {
  compareVersions,
  type InstallKind,
  type UpdateInstallView,
  type UpdateSettingsInput,
  type UpdateStatusView,
} from "@hivelive/shared";
import type { Config } from "../config.js";
import { HttpError } from "../lib/errors.js";

const SETTING_KEY = "updates";
const CACHE_KEY = "hl:updates:latest";
/** A successful check is good for a day; a failed one is retried after an hour. */
const CHECKED_TTL = 24 * 3600;
const FAILED_TTL = 3600;
/** Bigger than any HiveLive build, so a wrong file can't fill the disk. */
const MAX_ASSET_BYTES = 1024 * 1024 * 1024;
const MAX_SMALL_FILE_BYTES = 64 * 1024;

interface Checked {
  latest: UpdateStatusView["latest"];
  checkedAt: string;
  error: string | null;
}

/**
 * How this HiveLive installs an update (addendum 4). apps/server provides the real one; without it (tests, the
 * API on its own) HiveLive can only say how to update.
 */
export interface UpdateInstaller {
  kind: InstallKind;
  /** The release file this install updates from, or null when it can't update itself. */
  assetName(version: string): string | null;
  /** When it can't: why, and how to update instead. */
  manual(version: string): string | null;
  /**
   * Starts installing a downloaded, verified release file. HiveLive is stopped and started again soon after, so
   * this returns once the hand-over has begun.
   */
  apply(file: string, version: string): Promise<void>;
}

/** For a HiveLive started without apps/server's installer (`--role api`, tests). */
export const manualInstaller: UpdateInstaller = {
  kind: "source",
  assetName: () => null,
  manual: () => "This HiveLive can't update itself. Update it the way it was installed (for a checkout: git pull, then restart).",
  apply: () => Promise.reject(new Error("This HiveLive can't update itself.")),
};

export interface UpdateServiceDeps {
  prisma: PrismaClient;
  kv: KeyValueStore;
  version: string;
  updates: Config["updates"];
  /** Where downloads wait to be installed (DATA_DIR/updates). */
  downloadDir: string;
  installer?: UpdateInstaller;
  /** Test hook. */
  fetch?: typeof fetch;
}

interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

/**
 * Tells admins when a newer HiveLive is out (addendum 2, phase D). It asks GitHub for the repository's latest
 * published release (no drafts or pre-releases), only while an admin has HiveLive open and at most once a day,
 * or when they ask. The request carries nothing about this server: no id, version or counts (blueprint §12).
 *
 * An admin can then install it from here (addendum 4): the release's SHA256SUMS must be signed by the release
 * key, and the downloaded file must match it, before the installer runs it.
 */
export class UpdateService {
  private inFlight: Promise<Checked> | null = null;
  private readonly installer: UpdateInstaller;
  private job: Pick<UpdateInstallView, "state" | "progress" | "version" | "error"> = { state: "idle", progress: null, version: null, error: null };

  constructor(private readonly deps: UpdateServiceDeps) {
    this.installer = deps.installer ?? manualInstaller;
  }

  private async switchedOn(): Promise<boolean> {
    const row = await this.deps.prisma.appSetting.findUnique({ where: { key: SETTING_KEY } });
    return (row?.value as { enabled?: boolean } | undefined)?.enabled !== false;
  }

  async saveSettings(input: UpdateSettingsInput): Promise<UpdateStatusView> {
    const value = { enabled: input.enabled } as Prisma.InputJsonValue;
    await this.deps.prisma.appSetting.upsert({ where: { key: SETTING_KEY }, create: { key: SETTING_KEY, value }, update: { value } });
    return this.status();
  }

  /** The current state, checking GitHub first if the last check is over a day old (or `force`). */
  async status(force = false): Promise<UpdateStatusView> {
    const { version, updates } = this.deps;
    const enabled = updates.allowed && (await this.switchedOn());
    let checked: Checked | null = null;
    if (enabled) {
      const cached = await this.deps.kv.get(CACHE_KEY);
      checked = cached && !force ? (JSON.parse(cached) as Checked) : await this.check();
    }
    const latest = checked?.latest ?? null;
    const newer = Boolean(latest && version !== "unknown" && compareVersions(latest.version, version) > 0);
    return {
      current: version,
      enabled,
      disabledByServer: !updates.allowed,
      latest,
      newer,
      checkedAt: checked?.checkedAt ?? null,
      error: checked?.error ?? null,
      install: this.installView(newer && latest ? latest.version : null),
    };
  }

  private installView(version: string | null): UpdateInstallView {
    const { kind } = this.installer;
    // Asked about the newer release, or this build's own platform when there isn't one.
    const target = version ?? this.deps.version;
    let manual = this.installer.manual(target);
    let canInstall = manual === null && this.installer.assetName(target) !== null;
    if (canInstall && !this.deps.updates.publicKey) {
      canInstall = false;
      manual = "This build has no release signing key, so it can't check downloads. Download the new version from the release page.";
    }
    return { kind, canInstall, manual, ...this.job };
  }

  /**
   * Starts installing `version`, which must be the newer release the admin was shown. Returns at once; the
   * status shows the download's progress, then HiveLive restarts.
   */
  async install(version: string): Promise<UpdateStatusView> {
    if (this.job.state === "downloading" || this.job.state === "installing") {
      throw new HttpError(409, "UPDATE_RUNNING", `HiveLive ${this.job.version} is already being installed.`);
    }
    const status = await this.status();
    if (!status.enabled) throw new HttpError(409, "UPDATES_OFF", "Checking for updates is off.");
    if (!status.newer || status.latest?.version !== version) {
      throw new HttpError(409, "NOT_LATEST", `${version} isn't the newer release (latest: ${status.latest?.version ?? "none"}).`);
    }
    if (!status.install.canInstall) throw new HttpError(409, "CANT_INSTALL", status.install.manual ?? "This HiveLive can't update itself.");

    this.job = { state: "downloading", progress: 0, version, error: null };
    void this.run(version).catch((err: Error) => {
      this.job = { state: "failed", progress: null, version, error: `Couldn't install ${version}: ${err.message}` };
    });
    return this.status();
  }

  private async run(version: string): Promise<void> {
    const name = this.installer.assetName(version)!;
    const assets = await this.releaseAssets(version);
    const find = (n: string) => {
      const asset = assets.find((a) => a.name === n);
      if (!asset) throw new Error(`the release has no ${n}`);
      return asset;
    };
    const [sums, signature] = await Promise.all([this.downloadSmall(find("SHA256SUMS")), this.downloadSmall(find("SHA256SUMS.sig"))]);
    const expected = checkedSums(sums, signature, this.deps.updates.publicKey).get(name);
    if (!expected) throw new Error(`SHA256SUMS doesn't list ${name}`);

    const file = await this.downloadAsset(find(name), expected);
    this.job = { state: "installing", progress: null, version, error: null };
    await this.installer.apply(file, version);
  }

  /** The release's files, read by tag, so it's the version the admin chose even if a newer one came out since. */
  private async releaseAssets(version: string): Promise<ReleaseAsset[]> {
    const { apiUrl, repo } = this.deps.updates;
    const res = await this.get(`${apiUrl}/repos/${repo}/releases/tags/v${encodeURIComponent(version)}`, { Accept: "application/vnd.github+json" });
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} for the release`);
    const release = (await res.json()) as { assets?: ReleaseAsset[] };
    return (release.assets ?? []).filter((a) => typeof a?.name === "string" && typeof a.browser_download_url === "string");
  }

  /** Only the release's own files on GitHub, or the API's own origin (mirrors and tests). */
  private assetUrl(asset: ReleaseAsset): string {
    const { apiUrl, repo } = this.deps.updates;
    const url = asset.browser_download_url;
    const fromGithub = url.startsWith(`https://github.com/${repo}/releases/download/`);
    const fromApi = (() => {
      try {
        return new URL(url).origin === new URL(apiUrl).origin;
      } catch {
        return false;
      }
    })();
    if (!fromGithub && !fromApi) throw new Error(`${asset.name} isn't on GitHub's release downloads`);
    return url;
  }

  private get(url: string, headers: Record<string, string> = {}, timeoutMs = 30_000): Promise<Response> {
    const get = this.deps.fetch ?? fetch;
    // GitHub wants a User-Agent; a generic one, so nothing identifies this server.
    return get(url, { headers: { "User-Agent": "HiveLive", ...headers }, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  }

  private async downloadSmall(asset: ReleaseAsset): Promise<Buffer> {
    const res = await this.get(this.assetUrl(asset));
    if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${asset.name}`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_SMALL_FILE_BYTES) throw new Error(`${asset.name} is too big`);
    return body;
  }

  /** Streams the file to DATA_DIR/updates, hashing it on the way; only a matching file keeps its name. */
  private async downloadAsset(asset: ReleaseAsset, expectedSha256: string): Promise<string> {
    const dir = this.deps.downloadDir;
    await mkdir(dir, { recursive: true });
    const file = join(dir, asset.name);
    const part = `${file}.part`;
    const res = await this.get(this.assetUrl(asset), {}, 30 * 60_000);
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} downloading ${asset.name}`);
    const total = Number(res.headers.get("content-length")) || asset.size || 0;
    if (total > MAX_ASSET_BYTES) throw new Error(`${asset.name} is too big`);

    const hash = createHash("sha256");
    const out = createWriteStream(part);
    const closed = new Promise<void>((resolve, reject) => {
      out.on("finish", resolve);
      out.on("error", reject);
    });
    let received = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        received += chunk.length;
        if (received > MAX_ASSET_BYTES) throw new Error(`${asset.name} is too big`);
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
        if (total) this.job = { ...this.job, progress: Math.min(1, received / total) };
      }
      out.end();
      await closed;
    } catch (err) {
      out.destroy();
      await rm(part, { force: true });
      throw err;
    }
    if (hash.digest("hex") !== expectedSha256) {
      await rm(part, { force: true });
      throw new Error(`${asset.name} doesn't match the signed checksum`);
    }
    await rename(part, file);
    return file;
  }

  /** Removes what earlier updates left in DATA_DIR/updates. Best effort: a file still in use goes next time. */
  async cleanUp(): Promise<void> {
    if (this.job.state === "downloading" || this.job.state === "installing") return;
    const entries = await readdir(this.deps.downloadDir).catch(() => []);
    await Promise.all(entries.map((e) => rm(join(this.deps.downloadDir, e), { recursive: true, force: true }).catch(() => {})));
  }

  /** One request at a time, however many admins load the page at once. */
  private check(): Promise<Checked> {
    this.inFlight ??= this.fetchLatest().finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  private async fetchLatest(): Promise<Checked> {
    const { apiUrl, repo } = this.deps.updates;
    let result: Checked;
    try {
      const res = await this.get(`${apiUrl}/repos/${repo}/releases/latest`, { Accept: "application/vnd.github+json" }, 10_000);
      if (res.status === 404) {
        result = { latest: null, checkedAt: new Date().toISOString(), error: null };
      } else if (!res.ok) {
        throw new Error(`GitHub answered HTTP ${res.status}`);
      } else {
        const release = (await res.json()) as { tag_name?: string; html_url?: string; published_at?: string | null };
        if (!release.tag_name || !release.html_url) throw new Error("GitHub's answer had no release in it");
        result = {
          latest: { version: release.tag_name.replace(/^v/, ""), url: release.html_url, publishedAt: release.published_at ?? null },
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
    } catch (err) {
      result = { latest: null, checkedAt: new Date().toISOString(), error: `Couldn't check for updates: ${(err as Error).message}` };
    }
    await this.deps.kv.set(CACHE_KEY, JSON.stringify(result), result.error ? FAILED_TTL : CHECKED_TTL);
    return result;
  }
}

/**
 * Checks SHA256SUMS's signature (Ed25519, base64) against the release key (raw 32 bytes, base64url), then reads
 * it: file name → lowercase SHA-256. Throws if the signature doesn't match.
 */
export function checkedSums(sums: Buffer, signature: Buffer, publicKey: string): Map<string, string> {
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
  const sig = Buffer.from(signature.toString("utf8").trim(), "base64");
  if (sig.length !== 64 || !verify(null, sums, key, sig)) throw new Error("SHA256SUMS isn't signed by HiveLive's release key");
  const map = new Map<string, string>();
  for (const line of sums.toString("utf8").split(/\r?\n/)) {
    // sha256sum's format: hash, a space, then a space (text) or * (binary), then the name.
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (m) map.set(m[2]!, m[1]!.toLowerCase());
  }
  return map;
}
