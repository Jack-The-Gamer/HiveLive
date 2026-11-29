/**
 * The torrent engine in its own process (addendum 3): what HiveLive uses for streaming and the built-in download
 * client. Binding torrents to one network connection patches Node's networking, which only that process may
 * have; running it there always keeps one code path. host.ts is the other end.
 */
import { fork, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PreviewFileView, PreviewStats } from "@hivelive/shared";
import {
  TorrentEngineError,
  type DownloadInfo,
  type EngineApi,
  type EngineStatus,
  type RangeResponse,
  type TorrentEngineOptions,
} from "./engine.js";
import { connectionDownReason, networkAddress } from "./network.js";
import type { EngineHostOptions, HostMessage, ParentMessage } from "./protocol.js";

export interface EngineProcessOptions extends Omit<TorrentEngineOptions, "bound"> {
  /** The connection torrents must use (its OS name), or null for any. Change it with setNetwork(). */
  network?: string | null;
  /** How often the kill switch looks at the connection. Default 2s. */
  checkEveryMs?: number;
}

type Limits = { downloadBytesPerSec: number | null; uploadBytesPerSec: number | null };

const here = fileURLToPath(import.meta.url);
// Source in development and tests (run through tsx), compiled .js in packaged builds and Docker.
const HOST = join(dirname(here), `host${extname(here)}`);

/** Headers that belong to the hop to the engine, not to the response passed on. */
const HOP_HEADERS = new Set(["connection", "keep-alive", "date", "transfer-encoding"]);

export class EngineProcess implements EngineApi {
  private child: ChildProcess | null = null;
  private starting: Promise<ChildProcess> | null = null;
  private nextId = 1;
  private calls = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  private network: string | null;
  private mapPort: boolean;
  private limits: Limits | null = null;
  private readonly downloadListeners = new Set<(info: DownloadInfo) => void>();
  /** True while this process is restarting the engine on purpose, so that isn't counted as a crash. */
  private replacing = false;
  /** restore() was called: a restarted engine brings the downloads back too. */
  private restored = false;
  private closed = false;
  private crashes = 0;
  private respawn: NodeJS.Timeout | null = null;

  constructor(private readonly opts: EngineProcessOptions) {
    this.network = opts.network ?? null;
    this.mapPort = opts.mapPort === true;
  }

  private log(message: string) {
    (this.opts.log ?? console.warn)(message);
  }

  // ---- the child ----

  private spawn(): Promise<ChildProcess> {
    const options: EngineHostOptions = {
      previewRoot: this.opts.previewRoot,
      port: this.opts.port,
      discovery: this.opts.discovery,
      metadataTimeoutMs: this.opts.metadataTimeoutMs,
      saveEveryMs: this.opts.saveEveryMs,
      store: Boolean(this.opts.store),
      network: this.network,
      mapPort: this.mapPort,
      checkEveryMs: this.opts.checkEveryMs,
    };
    const execArgv = extname(HOST) === ".ts" ? ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href] : [];
    const child = fork(HOST, [], {
      execArgv,
      serialization: "advanced",
      env: { ...process.env, HIVELIVE_ENGINE: JSON.stringify(options) },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      windowsHide: true,
    });
    const startedAt = Date.now();
    return new Promise<ChildProcess>((resolve, reject) => {
      let ready = false;
      child.on("message", (raw) => {
        const message = raw as HostMessage;
        if (message.t === "ready") {
          ready = true;
          resolve(child);
        } else this.onMessage(child, message);
      });
      child.on("error", (err) => {
        if (!ready) reject(err);
      });
      child.on("exit", (code, signal) => {
        if (this.child === child) {
          this.child = null;
          this.starting = null;
        }
        const err = new Error("The torrent engine stopped unexpectedly. Try again in a moment.");
        for (const call of this.calls.values()) call.reject(err);
        this.calls.clear();
        if (this.replacing) return;
        if (!ready) return reject(new Error(`The torrent engine didn't start (exit ${signal ?? code}).`));
        if (this.closed || child.exitCode === 0) return;
        // Crashed: downloads come back on their own, slower each time it keeps happening.
        this.crashes = Date.now() - startedAt > 60_000 ? 1 : this.crashes + 1;
        this.log(`The torrent engine stopped (exit ${signal ?? code}); restarting it`);
        if (this.restored && !this.respawn) {
          this.respawn = setTimeout(() => {
            this.respawn = null;
            this.ensure().catch((e: Error) => this.log(`Couldn't restart the torrent engine: ${e.message}`));
          }, Math.min(60_000, 1000 * 2 ** this.crashes));
          this.respawn.unref();
        }
      });
    });
  }

  private onMessage(child: ChildProcess, message: HostMessage) {
    if (message.t === "log") return this.log(message.message);
    if (message.t === "download") {
      for (const listener of this.downloadListeners) listener(message.info as DownloadInfo);
      return;
    }
    if (message.t === "ok" || message.t === "err") {
      const call = this.calls.get(message.id);
      this.calls.delete(message.id);
      if (!call) return;
      if (message.t === "ok") call.resolve(message.value);
      else call.reject(message.code ? new TorrentEngineError(message.code, message.message) : new Error(message.message));
      return;
    }
    if (message.t === "store") {
      const store = this.opts.store;
      const reply = (m: ParentMessage) => {
        if (child.connected) child.send(m);
      };
      const run = async () => {
        if (!store) throw new Error("No store");
        if (message.op === "all") return store.all();
        if (message.op === "save") return store.save(message.arg as never);
        return store.remove(message.arg as string);
      };
      run().then(
        (value) => reply({ t: "store-ok", id: message.id, value }),
        (err: Error) => reply({ t: "store-err", id: message.id, message: err.message }),
      );
    }
  }

  /** The running child, started (and given back its downloads and limits) if needed. */
  private ensure(): Promise<ChildProcess> {
    if (this.closed) return Promise.reject(new Error("The torrent engine has been closed."));
    if (this.child?.connected) return Promise.resolve(this.child);
    this.starting ??= (async () => {
      const child = await this.spawn();
      this.child = child;
      if (this.restored) await this.send(child, "restore", []);
      if (this.limits) await this.send(child, "setLimits", [this.limits]);
      return child;
    })().catch((err: Error) => {
      this.starting = null;
      throw err;
    });
    return this.starting;
  }

  private send(child: ChildProcess, method: string, args: unknown[]): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      child.send({ t: "call", id, method, args } satisfies ParentMessage, (err) => {
        if (!err) return;
        this.calls.delete(id);
        reject(err);
      });
    });
  }

  private async call<T>(method: string, ...args: unknown[]): Promise<T> {
    return (await this.send(await this.ensure(), method, args)) as T;
  }

  /** Stops the child (saving progress) and waits for it to exit. */
  private async stopChild(): Promise<void> {
    const child = this.child ?? (this.starting ? await this.starting.catch(() => null) : null);
    this.child = null;
    this.starting = null;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const timer = setTimeout(() => child.kill(), 20_000);
    await this.send(child, "close", []).catch(() => {});
    await exited;
    clearTimeout(timer);
  }

  // ---- settings ----

  get networkName(): string | null {
    return this.network;
  }

  /**
   * Binds torrents to a connection (its OS name), or to any with null. The engine restarts with every torrent's
   * progress saved; downloads carry on once it's back.
   */
  async setNetwork(name: string | null): Promise<void> {
    if (name === this.network) return;
    this.network = name;
    if (!this.child && !this.starting) return;
    await this.stopChild();
    if (this.restored) await this.ensure();
  }

  // ---- EngineApi ----

  open(source: string | Uint8Array): Promise<string> {
    return this.call("open", source);
  }

  async release(infoHash: string): Promise<void> {
    // Nothing to release in an engine that isn't running (it stopped, and its streams with it).
    if (!this.child) return;
    await this.call("release", infoHash);
  }

  name(infoHash: string): Promise<string> {
    return this.call("name", infoHash);
  }

  videoFiles(infoHash: string): Promise<PreviewFileView[]> {
    return this.call("videoFiles", infoHash);
  }

  select(infoHash: string, fileIndex: number): Promise<void> {
    return this.call("select", infoHash, fileIndex);
  }

  stats(infoHash: string, fileIndex: number): Promise<PreviewStats> {
    return this.call("stats", infoHash, fileIndex);
  }

  localUrl(infoHash: string, fileIndex: number): Promise<string> {
    return this.call("localUrl", infoHash, fileIndex);
  }

  /** Through the engine's 127.0.0.1 file server: a stream can't cross IPC. */
  async respond(infoHash: string, fileIndex: number, rangeHeader: string | undefined, head = false): Promise<RangeResponse> {
    const url = await this.localUrl(infoHash, fileIndex);
    return new Promise<RangeResponse>((resolve, reject) => {
      const req = request(url, { method: head ? "HEAD" : "GET", headers: rangeHeader ? { range: rangeHeader } : {} }, (res) => {
        const status = res.statusCode ?? 500;
        if (status !== 200 && status !== 206 && status !== 416) {
          res.resume();
          return reject(new TorrentEngineError("NOT_OPEN", "That torrent isn't open."));
        }
        const headers: Record<string, string | number> = {};
        for (const [name, value] of Object.entries(res.headers)) {
          if (typeof value === "string" && !HOP_HEADERS.has(name)) headers[name] = value;
        }
        const body = head || status === 416 ? null : res;
        if (!body) res.resume();
        resolve({ status, headers, body });
      });
      req.on("error", reject);
      req.end();
    });
  }

  async restore(): Promise<number> {
    this.restored = true;
    if (this.child || this.starting) return this.call("restore");
    // Starting the engine restores its downloads (ensure); count them from the store.
    await this.ensure();
    return (await this.downloads()).length;
  }

  addDownload(input: { source: string | Uint8Array; path: string; tags: string[] }): Promise<string> {
    return this.call("addDownload", input);
  }

  downloads(): Promise<DownloadInfo[]> {
    return this.call("downloads");
  }

  pause(infoHash: string): Promise<void> {
    return this.call("pause", infoHash);
  }

  resume(infoHash: string): Promise<void> {
    return this.call("resume", infoHash);
  }

  remove(infoHash: string, deleteFiles: boolean): Promise<void> {
    return this.call("remove", infoHash, deleteFiles);
  }

  async setMapPort(on: boolean): Promise<void> {
    if (this.mapPort === on) return;
    this.mapPort = on;
    const child = this.child;
    if (!child) return;
    this.replacing = true;
    child.kill();
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    this.replacing = false;
    if (!this.closed && this.restored) await this.ensure();
  }

  onDownload(listener: (info: DownloadInfo) => void): () => void {
    this.downloadListeners.add(listener);
    return () => {
      this.downloadListeners.delete(listener);
    };
  }

  async setLimits(limits: Limits): Promise<void> {
    this.limits = limits;
    if (this.child) await this.call("setLimits", limits);
  }

  swarmPresent(infoHash: string): Promise<boolean> {
    return this.call("swarmPresent", infoHash);
  }

  async status(): Promise<EngineStatus> {
    if (this.child?.connected) return this.call("status");
    // Not running: nothing is open. Say what the connection looks like anyway (down: nothing could run).
    const address = this.network ? networkAddress(this.network) : null;
    return {
      network: this.network ? { name: this.network, address, up: Boolean(address) } : null,
      suspended: this.network && !address ? connectionDownReason(this.network) : null,
      suspendedAt: null,
      port: null,
      downloads: 0,
      streams: 0,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.respawn) clearTimeout(this.respawn);
    await this.stopChild();
  }
}
