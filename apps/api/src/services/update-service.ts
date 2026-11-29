import type { Prisma, PrismaClient } from "@hivelive/db";
import type { KeyValueStore } from "@hivelive/runtime";
import { compareVersions, type UpdateSettingsInput, type UpdateStatusView } from "@hivelive/shared";
import type { Config } from "../config.js";

const SETTING_KEY = "updates";
const CACHE_KEY = "hl:updates:latest";
/** A successful check is good for a day; a failed one is retried after an hour. */
const CHECKED_TTL = 24 * 3600;
const FAILED_TTL = 3600;

interface Checked {
  latest: UpdateStatusView["latest"];
  checkedAt: string;
  error: string | null;
}

export interface UpdateServiceDeps {
  prisma: PrismaClient;
  kv: KeyValueStore;
  version: string;
  updates: Config["updates"];
  /** Test hook. */
  fetch?: typeof fetch;
}

/**
 * Tells admins when a newer HiveLive is out (addendum 2, phase D). It asks GitHub for the repository's latest
 * published release (no drafts or pre-releases), only while an admin has HiveLive open and at most once a day,
 * or when they ask. The request carries nothing about this server: no id, version or counts (blueprint §12).
 */
export class UpdateService {
  private inFlight: Promise<Checked> | null = null;

  constructor(private readonly deps: UpdateServiceDeps) {}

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
    return {
      current: version,
      enabled,
      disabledByServer: !updates.allowed,
      latest,
      newer: Boolean(latest && version !== "unknown" && compareVersions(latest.version, version) > 0),
      checkedAt: checked?.checkedAt ?? null,
      error: checked?.error ?? null,
    };
  }

  /** One request at a time, however many admins load the page at once. */
  private check(): Promise<Checked> {
    this.inFlight ??= this.fetchLatest().finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  private async fetchLatest(): Promise<Checked> {
    const { apiUrl, repo } = this.deps.updates;
    const get = this.deps.fetch ?? fetch;
    let result: Checked;
    try {
      const res = await get(`${apiUrl}/repos/${repo}/releases/latest`, {
        // GitHub wants a User-Agent; a generic one, so nothing identifies this server.
        headers: { Accept: "application/vnd.github+json", "User-Agent": "HiveLive" },
        signal: AbortSignal.timeout(10_000),
      });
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
