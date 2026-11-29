import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Worker } from "node:worker_threads";
import {
  pluginManifestSchema,
  SUPPORTED_PLUGIN_KINDS,
  type PluginKind,
  type PluginManifest,
  type PluginStatus,
  type PluginView,
} from "@hivelive/shared";
import { checkWebhookUrl } from "@hivelive/shared/node";
import { readPluginPackage } from "./package.js";
import type { PluginStore } from "./store.js";

export class PluginError extends Error {
  constructor(
    message: string,
    /** True when HiveLive switched the plugin off because of this. */
    readonly disabled = false,
  ) {
    super(message);
  }
}

export interface PluginManagerOptions {
  /** PLUGINS_DIR: one folder per plugin, named after its id. */
  dir: string;
  store: PluginStore;
  log?: { info(m: string): void; warn(m: string): void };
  /** A call that takes longer than this is treated as hung: the worker is stopped and the plugin switched off. */
  callTimeoutMs?: number;
  /** Per-plugin heap limit for its worker. */
  memoryMb?: number;
  /** Largest response body a plugin may fetch. */
  maxResponseBytes?: number;
  /** For tests: let "guarded" hosts (typed in by members) be localhost. */
  allowLocalhost?: boolean;
}

export interface CallOptions {
  /** Hosts this call may also reach: addresses typed into the plugin's settings (e.g. an indexer's URL). */
  extraHosts?: string[];
  /** Check extraHosts like webhooks (no localhost/link-local): for addresses members can type. */
  guardExtraHosts?: boolean;
}

interface Running {
  worker: Worker;
  manifest: PluginManifest;
  mtimeMs: number;
  ready: Promise<void>;
  calls: Map<number, { resolve: (json: string) => void; reject: (err: Error) => void; timer: NodeJS.Timeout; opts: CallOptions }>;
  nextCall: number;
  idleTimer: NodeJS.Timeout | null;
}

/** Stop a plugin's worker after this long without calls. */
const IDLE_MS = 10 * 60_000;

const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

/** "*.example.com" matches sub.example.com (not example.com); entries without a port match any port. */
export function hostAllowed(host: string, patterns: string[]): boolean {
  const [name] = host.split(":") as [string];
  return patterns.some((p) => {
    const hasPort = p.includes(":");
    const target = hasPort ? host : name;
    const pat = hasPort ? p : p.split(":")[0]!;
    return pat.startsWith("*.") ? target.endsWith(pat.slice(1)) && target.length > pat.length - 1 : target === pat;
  });
}

/**
 * Plugins (blueprint §11): discovered from PLUGINS_DIR, recorded in the Plugin table, off until an admin enables
 * them. Each enabled plugin runs in its own worker thread (see sandbox-worker.mjs) and can only fetch from its
 * declared allowedHosts, plus whatever addresses its configuration names. A plugin that hangs, crashes, won't
 * load, or reaches for an undeclared host is switched off automatically, with the reason shown in Settings.
 * Errors a plugin reports itself (e.g. "the indexer is down") are passed on like any adapter error.
 *
 * This is isolation against careless plugins, not a hardened security boundary: only install plugins you trust.
 */
export class PluginManager {
  private readonly running = new Map<string, Running>();
  private readonly log: { info(m: string): void; warn(m: string): void };
  /** Folders that couldn't be read at the last scan, by folder name. */
  private problems = new Map<string, string>();

  constructor(private readonly opts: PluginManagerOptions) {
    this.log = opts.log ?? { info: () => {}, warn: () => {} };
  }

  get dir(): string {
    return this.opts.dir;
  }

  // ---- discovery ----

  private async readManifest(folder: string): Promise<PluginManifest> {
    const path = join(this.opts.dir, folder, "manifest.json");
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path, "utf8"));
    } catch (err) {
      throw new Error(existsSync(path) ? `manifest.json isn't valid JSON (${(err as Error).message})` : "No manifest.json in this folder");
    }
    const parsed = pluginManifestSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`manifest.json: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
    if (parsed.data.id !== folder) throw new Error(`The folder must be named after the plugin's id ("${parsed.data.id}")`);
    if (!existsSync(this.entryPath(parsed.data))) throw new Error(`The entry file ${parsed.data.entry} is missing`);
    return parsed.data;
  }

  private entryPath(m: PluginManifest): string {
    const folder = resolve(this.opts.dir, m.id);
    const path = resolve(folder, m.entry);
    if (!path.startsWith(folder + sep)) throw new Error("entry must be inside the plugin folder");
    return path;
  }

  /** Reads PLUGINS_DIR and records what's there. New plugins start disabled; changed code reloads. */
  async scan(): Promise<void> {
    const { store } = this.opts;
    const folders = existsSync(this.opts.dir)
      ? (await readdir(this.opts.dir, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name)
      : [];
    const problems = new Map<string, string>();
    for (const folder of folders) {
      try {
        const m = await this.readManifest(folder);
        await store.save({ id: m.id, name: m.name, kind: m.kind, version: m.version, manifest: m });
      } catch (err) {
        problems.set(folder, (err as Error).message);
      }
    }
    this.problems = problems;
  }

  private status(row: { id: string; kind: string; enabled: boolean; lastError: string | null }): PluginStatus {
    if (this.problems.has(row.id)) return "invalid";
    if (!existsSync(join(this.opts.dir, row.id))) return "missing";
    if (!SUPPORTED_PLUGIN_KINDS.includes(row.kind as PluginKind)) return "unsupported";
    if (row.enabled) return "ready";
    return row.lastError ? "error" : "disabled";
  }

  /** Everything installed (rescanning first), for Settings → Plugins. */
  async list(): Promise<PluginView[]> {
    await this.scan();
    const rows = await this.opts.store.all();
    const views: PluginView[] = rows.map((r) => {
      const m = r.manifest as unknown as PluginManifest;
      const status = this.status(r);
      return {
        id: r.id,
        name: r.name,
        kind: r.kind as PluginKind,
        version: r.version,
        description: m.description ?? null,
        author: m.author ?? null,
        allowedHosts: m.allowedHosts ?? [],
        needsApiKey: m.needsApiKey ?? true,
        enabled: r.enabled,
        status,
        error:
          status === "invalid"
            ? this.problems.get(r.id)!
            : status === "missing"
              ? `The folder ${r.id} is no longer in the plugins folder`
              : status === "unsupported"
                ? `${r.kind} plugins aren't supported yet`
                : r.lastError,
        errorAt: r.errorAt?.toISOString() ?? null,
      };
    });
    // Folders that never made it into the table (bad manifest, wrong folder name...).
    for (const [folder, error] of this.problems) {
      if (rows.some((r) => r.id === folder)) continue;
      views.push({ id: folder, name: folder, kind: "indexer", version: "?", description: null, author: null, allowedHosts: [], needsApiKey: true, enabled: false, status: "invalid", error, errorAt: null });
    }
    return views;
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.scan();
    const row = await this.opts.store.get(id);
    if (!row) throw new PluginError("No plugin with that id");
    if (enabled) {
      const status = this.status({ ...row, enabled: true });
      if (status !== "ready") throw new PluginError(status === "unsupported" ? `${row.kind} plugins aren't supported yet` : (this.problems.get(id) ?? "The plugin's folder is missing"));
    }
    await this.opts.store.update(id, enabled ? { enabled: true, lastError: null, errorAt: null } : { enabled: false });
    if (!enabled) await this.stop(id);
  }

  /** Enabled plugins of a kind, with their manifests (e.g. for indexer and notification pickers). */
  async enabledOfKind(kind: PluginKind): Promise<PluginManifest[]> {
    const rows = (await this.opts.store.all()).filter((r) => r.kind === kind && r.enabled);
    return rows.filter((r) => existsSync(join(this.opts.dir, r.id))).map((r) => r.manifest as unknown as PluginManifest);
  }

  async manifest(id: string): Promise<PluginManifest | null> {
    const row = await this.opts.store.get(id);
    return row ? (row.manifest as unknown as PluginManifest) : null;
  }

  /** Switches a plugin off and records why (shown in Settings). */
  async disable(id: string, reason: string): Promise<void> {
    this.log.warn(`Plugin ${id} switched off: ${reason}`);
    await this.opts.store.update(id, { enabled: false, lastError: reason, errorAt: new Date() });
    await this.stop(id, `switched off: ${reason}`);
  }

  // ---- installing ----

  /**
   * Installs a plugin from an uploaded .zip (see readPluginPackage), or updates the one with the same id. The
   * folder is written to a hidden temporary name first and then renamed into place, so a half-written plugin is
   * never picked up. New plugins start switched off. An update that changes what the plugin is or which hosts it
   * can reach is switched off too, so an admin looks at it again.
   */
  async install(zip: Uint8Array): Promise<{ id: string; updated: boolean; switchedOff: boolean }> {
    const { manifest, files } = readPluginPackage(zip);
    const dir = resolve(this.opts.dir);
    const target = join(dir, manifest.id);
    const incoming = join(dir, `.incoming-${randomBytes(6).toString("hex")}`);
    try {
      for (const [name, bytes] of files) {
        const path = resolve(incoming, name);
        if (!path.startsWith(incoming + sep)) throw new PluginError(`Unsafe path in the plugin: ${name}`);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, bytes);
      }
      const updated = existsSync(target);
      if (updated) {
        const old = join(dir, `.replaced-${randomBytes(6).toString("hex")}`);
        await rename(target, old);
        await rename(incoming, target);
        await rm(old, { recursive: true, force: true });
      } else {
        await rename(incoming, target);
      }
      await this.stop(manifest.id, "The plugin was updated");

      const before = await this.opts.store.get(manifest.id);
      const was = before?.manifest as PluginManifest | undefined;
      const sameHosts = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((h) => b.includes(h));
      const switchedOff = Boolean(before?.enabled && (was?.kind !== manifest.kind || !sameHosts(was?.allowedHosts, manifest.allowedHosts)));
      if (switchedOff) await this.opts.store.update(manifest.id, { enabled: false, lastError: null, errorAt: null });
      await this.scan();
      this.log.info(`Plugin ${manifest.id} ${manifest.version} ${updated ? "updated" : "installed"}`);
      return { id: manifest.id, updated, switchedOff };
    } finally {
      await rm(incoming, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Stops a plugin and deletes its folder and record. Also clears out a folder that never loaded. */
  async uninstall(id: string): Promise<void> {
    const dir = resolve(this.opts.dir);
    const folder = resolve(dir, id);
    // Only a direct subfolder, and never one of the hidden ones install() uses.
    if (id.startsWith(".") || dirname(folder) !== dir) throw new PluginError("No plugin with that id");
    if (!(await this.opts.store.get(id)) && !existsSync(folder)) throw new PluginError("No plugin with that id");
    await this.stop(id, "The plugin was removed");
    await rm(folder, { recursive: true, force: true });
    await this.opts.store.remove(id);
    this.problems.delete(id);
    this.log.info(`Plugin ${id} removed`);
  }

  // ---- running ----

  /** Stops a plugin's worker; calls still waiting fail with `reason`. */
  private async stop(id: string, reason = "The plugin was stopped"): Promise<void> {
    const r = this.running.get(id);
    if (!r) return;
    this.running.delete(id);
    if (r.idleTimer) clearTimeout(r.idleTimer);
    for (const c of r.calls.values()) {
      clearTimeout(c.timer);
      c.reject(new PluginError(reason, true));
    }
    await r.worker.terminate();
  }

  private async start(manifest: PluginManifest, mtimeMs: number): Promise<Running> {
    const entry = this.entryPath(manifest);
    const source = await readFile(entry, "utf8");
    const worker = new Worker(new URL("./sandbox-worker.mjs", import.meta.url), {
      workerData: { id: manifest.id, source, filename: `${manifest.id}/${manifest.entry}` },
      // No loader hooks, no environment, bounded memory.
      execArgv: [],
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: this.opts.memoryMb ?? 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
    });
    worker.unref();
    const running: Running = { worker, manifest, mtimeMs, ready: Promise.resolve(), calls: new Map(), nextCall: 0, idleTimer: null };
    running.ready = new Promise<void>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error("didn't finish loading within 10 seconds")), 10_000);
      worker.on("message", (m: { type: string; [k: string]: unknown }) => {
        if (m.type === "ready") {
          clearTimeout(timer);
          resolveReady();
        } else if (m.type === "load-error") {
          clearTimeout(timer);
          rejectReady(new Error(`couldn't load: ${String(m.message)}`));
        } else if (m.type === "result") {
          const call = running.calls.get(m.callId as number);
          if (!call) return;
          running.calls.delete(m.callId as number);
          clearTimeout(call.timer);
          call.resolve(String(m.json));
        } else if (m.type === "log") {
          const line = `[plugin ${manifest.id}] ${String(m.message)}`;
          if (m.level === "warn" || m.level === "error") this.log.warn(line);
          else this.log.info(line);
        } else if (m.type === "host") {
          void this.answer(running, m.requestId as number, m.request as Record<string, unknown>);
        }
      });
      worker.on("error", (err) => rejectReady(err));
    });
    running.ready.catch(() => {}); // awaited by call()
    worker.on("error", (err) => void this.crashed(manifest.id, running, `crashed: ${err.message}`));
    worker.on("exit", (code) => {
      if (this.running.get(manifest.id) === running) void this.crashed(manifest.id, running, `stopped unexpectedly (exit code ${code})`);
    });
    return running;
  }

  private async crashed(id: string, running: Running, reason: string) {
    if (this.running.get(id) !== running) return;
    await this.disable(id, reason);
  }

  /** A host request from the plugin: today only fetch, checked against its allowed hosts. */
  private async answer(running: Running, requestId: number, request: Record<string, unknown>): Promise<void> {
    const reply = (payload: { value?: unknown; error?: string }) =>
      running.worker.postMessage({ type: "host-reply", requestId, json: JSON.stringify(payload) });
    if (request.type !== "fetch") return reply({ error: "Unknown request" });

    const url = String(request.url);
    const host = hostOf(url);
    if (!host || !/^https?:\/\//i.test(url)) return reply({ error: "Plugins can only fetch http:// and https:// URLs" });
    const calls = [...running.calls.values()];
    const declared = hostAllowed(host, running.manifest.allowedHosts);
    const extra = calls.find((c) => c.opts.extraHosts?.includes(host));
    if (!declared && !extra) {
      // Not answered: the plugin is stopped, and the calls in progress fail with the reason.
      await this.disable(running.manifest.id, `tried to reach ${host}, which isn't in its allowedHosts`);
      return;
    }
    try {
      if (!declared && extra?.opts.guardExtraHosts) await checkWebhookUrl(url, { allowLocalhost: this.opts.allowLocalhost });
      const res = await fetch(url, {
        method: String(request.method ?? "GET"),
        headers: (request.headers as Record<string, string>) ?? {},
        body: request.body == null ? undefined : String(request.body),
        // Redirects come back to the plugin, so following one goes through this check again.
        redirect: "manual",
        signal: AbortSignal.timeout(this.opts.callTimeoutMs ?? 15_000),
      });
      const max = this.opts.maxResponseBytes ?? 10 * 1024 * 1024;
      const buf = await res.arrayBuffer();
      if (buf.byteLength > max) return reply({ error: `Response too large (over ${Math.round(max / 1024 / 1024)} MB)` });
      reply({
        value: {
          status: res.status,
          statusText: res.statusText,
          url,
          headers: Object.fromEntries(res.headers.entries()),
          body: new TextDecoder().decode(buf),
        },
      });
    } catch (err) {
      reply({ error: (err as Error).message || "Request failed" });
    }
  }

  private async get(id: string): Promise<Running> {
    const row = await this.opts.store.get(id);
    if (!row) throw new PluginError(`The plugin "${id}" isn't installed`);
    if (!row.enabled) throw new PluginError(`The plugin "${row.name}" is turned off${row.lastError ? ` (${row.lastError})` : ""}`);
    const manifest = row.manifest as unknown as PluginManifest;
    if (!SUPPORTED_PLUGIN_KINDS.includes(manifest.kind)) throw new PluginError(`${manifest.kind} plugins aren't supported yet`);
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(this.entryPath(manifest))).mtimeMs;
    } catch {
      throw new PluginError(`The plugin "${row.name}" is missing from the plugins folder`);
    }
    const current = this.running.get(id);
    // Restart when the code changed on disk.
    if (current && current.mtimeMs === mtimeMs && current.manifest.version === manifest.version) return current;
    if (current) await this.stop(id);
    const running = await this.start(manifest, mtimeMs);
    this.running.set(id, running);
    try {
      await running.ready;
    } catch (err) {
      await this.disable(id, (err as Error).message);
      throw new PluginError(`The plugin "${row.name}" ${(err as Error).message}`, true);
    }
    return running;
  }

  /**
   * Calls a plugin function. Arguments and the result travel as JSON. Hangs and crashes switch the plugin off
   * (PluginError.disabled); errors the plugin throws come back as PluginError and leave it on.
   */
  async call<T>(id: string, method: string, args: unknown[], opts: CallOptions = {}): Promise<T> {
    const running = await this.get(id);
    if (running.idleTimer) clearTimeout(running.idleTimer);
    const callId = ++running.nextCall;
    const timeoutMs = this.opts.callTimeoutMs ?? 15_000;
    const extraHosts = (opts.extraHosts ?? []).map((h) => h.toLowerCase());
    const json = await new Promise<string>((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        running.calls.delete(callId);
        rejectCall(new PluginError(`didn't answer within ${Math.round(timeoutMs / 1000)} seconds`, true));
        void this.disable(id, `${method}() didn't answer within ${Math.round(timeoutMs / 1000)} seconds`);
      }, timeoutMs);
      running.calls.set(callId, { resolve: resolveCall, reject: rejectCall, timer, opts: { ...opts, extraHosts } });
      running.worker.postMessage({ type: "call", callId, method, argsJson: JSON.stringify(args) });
    });
    if (running.calls.size === 0 && this.running.get(id) === running) {
      running.idleTimer = setTimeout(() => void this.stop(id), IDLE_MS);
      running.idleTimer.unref();
    }
    const out = JSON.parse(json) as { value?: T; error?: string; missing?: boolean };
    if (out.missing) {
      await this.disable(id, out.error!);
      throw new PluginError(out.error!, true);
    }
    if (out.error !== undefined) throw new PluginError(out.error);
    return out.value as T;
  }

  async close(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
  }
}
