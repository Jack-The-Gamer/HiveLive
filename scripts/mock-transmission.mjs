// A fake Transmission RPC for tests and local development. Nothing is downloaded: added torrents count up
// to 100% over `durationMs`, then "seed". Speaks the real protocol: a 409 hands out the session id, Basic auth
// when a username is set, labels on add (RPC 17+) or via torrent-set (RPC 16).
//
//   pnpm mock:transmission
//   Settings → Download client: Transmission, URL http://127.0.0.1:9091, username "admin", password "adminadmin"
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/**
 * @param {{ port?: number, username?: string | null, password?: string, durationMs?: number, rpcVersion?: number, sampleFile?: string }} [options]
 *   sampleFile: when set, a finished torrent becomes a real folder on disk (downloadDir/name/name.mp4), so
 *   HiveLive's organizer and player have something to work with.
 */
export async function startMockTransmission(options = {}) {
  const { port = 0, username = "admin", password = "adminadmin", durationMs = 60_000, rpcVersion = 17, sampleFile } = options;
  let sessionId = randomBytes(12).toString("hex");
  /** @type {Map<string, {hash: string, name: string, size: number, labels: string[], downloadDir: string, activeMs: number, resumedAt: number | null, id: number, materialized?: boolean}>} */
  const torrents = new Map();
  let nextId = 1;

  const progressOf = (t) => Math.min(1, (t.activeMs + (t.resumedAt ? Date.now() - t.resumedAt : 0)) / durationMs);

  function materialize(t) {
    if (!sampleFile || t.materialized || !isAbsolute(t.downloadDir)) return;
    const dir = join(t.downloadDir, t.name);
    const base = t.name.replace(/\s+/g, ".");
    mkdirSync(dir, { recursive: true });
    copyFileSync(sampleFile, join(dir, `${base}.mp4`));
    writeFileSync(join(dir, `${base}.en.srt`), "1\r\n00:00:01,000 --> 00:00:05,000\r\n(Mock subtitle) The first line.\r\n");
    t.materialized = true;
  }

  function view(t) {
    const progress = progressOf(t);
    const paused = t.resumedAt === null;
    const done = progress >= 1;
    if (done) materialize(t);
    const rate = !done && !paused ? Math.round((t.size / durationMs) * 1000) : 0;
    return {
      id: t.id,
      hashString: t.hash,
      name: t.name,
      percentDone: progress,
      rateDownload: rate,
      eta: rate ? Math.round(((1 - progress) * t.size) / rate) : -1,
      status: paused ? 0 : done ? 6 : 4,
      error: 0,
      errorString: "",
      totalSize: t.size,
      sizeWhenDone: t.size,
      downloadDir: t.downloadDir,
      labels: rpcVersion >= 16 ? t.labels : undefined,
    };
  }

  /** `ids` may be hashes or numeric ids; absent means all. */
  const select = (ids) => [...torrents.values()].filter((t) => !ids || ids.includes(t.hash) || ids.includes(t.id));

  const server = createServer((req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    if (new URL(req.url ?? "/", "http://mock").pathname !== "/transmission/rpc") return send(404, "Not found");
    if (username) {
      const auth = req.headers.authorization?.replace(/^Basic /, "");
      const [u, p] = auth ? Buffer.from(auth, "base64").toString().split(":") : [];
      if (u !== username || p !== password) return send(401, "Unauthorized", { "WWW-Authenticate": 'Basic realm="Transmission"' });
    }
    if (req.headers["x-transmission-session-id"] !== sessionId) return send(409, "Conflict", { "X-Transmission-Session-Id": sessionId });

    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const { method, arguments: args = {} } = JSON.parse(raw || "{}");
      const ok = (a = {}) => send(200, { result: "success", arguments: a });
      switch (method) {
        case "session-get":
          return ok({ version: "4.0.6 (mock)", "rpc-version": rpcVersion, "download-dir": "/downloads" });
        case "torrent-add": {
          const source = String(args.filename ?? "");
          if (!source) return send(200, { result: "invalid or corrupt torrent file" });
          const hash = source.match(/xt=urn:btih:([a-z0-9]{40})/i)?.[1]?.toLowerCase() ?? createHash("sha1").update(source).digest("hex");
          const existing = torrents.get(hash);
          if (existing) return ok({ "torrent-duplicate": { id: existing.id, hashString: hash, name: existing.name } });
          const name = (source.startsWith("magnet:") && new URL(source).searchParams.get("dn")) || `Torrent ${hash.slice(0, 8)}`;
          const t = {
            hash,
            name,
            size: 1_000_000_000 + (parseInt(hash.slice(0, 6), 16) % 3_000_000_000),
            labels: rpcVersion >= 17 && Array.isArray(args.labels) ? args.labels : [],
            downloadDir: String(args["download-dir"] || "/downloads"),
            activeMs: 0,
            resumedAt: Date.now(),
            id: nextId++,
          };
          torrents.set(hash, t);
          return ok({ "torrent-added": { id: t.id, hashString: hash, name } });
        }
        case "torrent-set":
          if (Array.isArray(args.labels)) for (const t of select(args.ids)) t.labels = args.labels;
          return ok();
        case "torrent-get":
          return ok({ torrents: select(args.ids).map(view) });
        case "torrent-stop":
          for (const t of select(args.ids)) {
            if (t.resumedAt !== null) {
              t.activeMs += Date.now() - t.resumedAt;
              t.resumedAt = null;
            }
          }
          return ok();
        case "torrent-start":
          for (const t of select(args.ids)) if (t.resumedAt === null) t.resumedAt = Date.now();
          return ok();
        case "torrent-remove":
          for (const t of select(args.ids)) torrents.delete(t.hash);
          return ok();
        default:
          return send(200, { result: "method name not recognized" });
      }
    });
  });

  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const actualPort = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    torrents,
    /** Makes the next request get a 409, like Transmission does when its session id changes. */
    rotateSession: () => (sessionId = randomBytes(12).toString("hex")),
    close: () => new Promise((r) => server.close(() => r(undefined))),
  };
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  //   pnpm mock:transmission --sample data/sample.mp4 --duration 20000
  const { values } = parseArgs({ options: { port: { type: "string" }, duration: { type: "string" }, sample: { type: "string" } } });
  const port = Number(values.port ?? 9091);
  const durationMs = Number(values.duration ?? 60_000);
  const sampleFile = values.sample ? resolve(values.sample) : undefined;
  if (sampleFile && !existsSync(sampleFile)) {
    console.error(`Sample video not found: ${sampleFile}`);
    process.exit(1);
  }
  const mock = await startMockTransmission({ port, durationMs, sampleFile });
  console.log(`Mock Transmission on ${mock.url} (username "admin", password "adminadmin"); downloads take ${durationMs / 1000}s`);
  if (sampleFile) console.log(`Finished downloads are written to the download folder as copies of ${sampleFile}`);
}
