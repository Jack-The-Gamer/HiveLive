/**
 * The torrent engine's own process (addendum 3), started by EngineProcess with child_process.fork. Its networking
 * can be pinned to one connection (bind.ts) without touching HiveLive's other connections, and a kill switch
 * suspends every torrent while that connection is down.
 *
 * Over IPC: the parent calls engine methods ({ t: "call" }); the engine asks the parent to save downloads
 * ({ t: "store" }), since their saved state lives in HiveLive's database. Streams and FFmpeg read files over the
 * engine's 127.0.0.1 HTTP server, as before.
 */
import { bindTo } from "./bind.js";
import { connectionDownReason, networkAddress } from "./network.js";
import type { EngineHostOptions, HostMessage, ParentMessage } from "./protocol.js";

const options = JSON.parse(process.env.HIVELIVE_ENGINE ?? "{}") as EngineHostOptions;
const send = (message: HostMessage) => process.send?.(message);
const log = (message: string) => send({ t: "log", message });

if (!process.send) {
  console.error("The torrent engine runs as part of HiveLive; it isn't started on its own.");
  process.exit(1);
}

// Before WebTorrent (or anything that opens a socket) loads.
const network = options.network;
let address: string | null = null;
if (network) {
  address = networkAddress(network);
  bindTo(address);
}

// ---- the store, in the parent ----

let nextStoreId = 1;
const storeCalls = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
function storeCall(op: "all" | "save" | "remove", arg?: unknown): Promise<unknown> {
  const id = nextStoreId++;
  return new Promise((resolve, reject) => {
    storeCalls.set(id, { resolve, reject });
    send({ t: "store", id, op, arg });
  });
}

const { TorrentEngine, TorrentEngineError } = await import("./engine.js");
const engine = new TorrentEngine({
  previewRoot: options.previewRoot,
  port: options.port,
  discovery: options.discovery,
  metadataTimeoutMs: options.metadataTimeoutMs,
  saveEveryMs: options.saveEveryMs,
  bound: Boolean(network),
  mapPort: options.mapPort === true,
  onDownload: (info) => send({ t: "download", info }),
  log,
  store: options.store
    ? {
        all: () => storeCall("all") as never,
        save: (t) => storeCall("save", t) as Promise<void>,
        remove: (h) => storeCall("remove", h) as Promise<void>,
      }
    : undefined,
});

if (network && !address) await engine.suspend(connectionDownReason(network));

// ---- the kill switch ----

let checking = false;
async function check() {
  if (!network || checking) return;
  checking = true;
  try {
    const now = networkAddress(network);
    if (now === address) return;
    // Down, or a new address: stop everything bound to the old one first.
    await engine.suspend(now ? `The network connection "${network}" changed address.` : connectionDownReason(network));
    address = now;
    bindTo(now);
    if (now) await engine.wake();
  } catch (err) {
    log(`Network check failed: ${(err as Error).message}`);
  } finally {
    checking = false;
  }
}
const guard = network ? setInterval(() => void check(), options.checkEveryMs ?? 2000) : null;

// ---- calls from the parent ----

const METHODS = new Set([
  "open",
  "release",
  "name",
  "videoFiles",
  "select",
  "stats",
  "localUrl",
  "restore",
  "addDownload",
  "downloads",
  "pause",
  "resume",
  "remove",
  "setLimits",
  "swarmPresent",
]);

let closing: Promise<void> | null = null;
function close(): Promise<void> {
  if (guard) clearInterval(guard);
  closing ??= engine.close();
  return closing;
}

process.on("message", (raw) => {
  const message = raw as ParentMessage;
  if (message.t === "store-ok" || message.t === "store-err") {
    const call = storeCalls.get(message.id);
    storeCalls.delete(message.id);
    if (message.t === "store-ok") call?.resolve(message.value);
    else call?.reject(new Error(message.message));
    return;
  }
  if (message.t !== "call") return;
  const { id, method, args } = message;
  void (async () => {
    try {
      let value: unknown;
      if (method === "status") {
        const status = await engine.status();
        value = { ...status, network: network ? { name: network, address, up: Boolean(address) } : null };
      } else if (method === "close") {
        await close();
      } else if (METHODS.has(method)) {
        value = await (engine as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]!(...args);
      } else {
        throw new Error(`Unknown engine method ${method}`);
      }
      send({ t: "ok", id, value });
    } catch (err) {
      const code = err instanceof TorrentEngineError ? err.code : undefined;
      send({ t: "err", id, message: (err as Error).message, code });
    }
    if (method === "close") process.disconnect();
  })();
});

// HiveLive went away without closing us: save what we can and stop.
process.on("disconnect", () => {
  void close().finally(() => process.exit(0));
});

send({ t: "ready" });
