// A fake qBittorrent Web API for tests and local development. Nothing is downloaded:
// added torrents just count up to 100% over `durationMs`, then "seed".
//
//   pnpm mock:qbittorrent
//   Settings → Download client: URL http://127.0.0.1:8089, username "admin", password "adminadmin"
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

/**
 * @param {{ port?: number, username?: string | null, password?: string, durationMs?: number, apiVersion?: string, sampleFile?: string }} [options]
 *   sampleFile: when set, a finished torrent becomes a real folder on disk (savePath/name/name.mp4, copied
 *   from this file), so HiveLive's organizer and player have something to work with.
 */
export async function startMockQbittorrent(options = {}) {
  const { port = 0, username = "admin", password = "adminadmin", durationMs = 60_000, apiVersion = "2.11.2", sampleFile } = options;
  const stopStart = Number(apiVersion.split(".")[1]) >= 11;
  const sessions = new Set();
  /** @type {Map<string, {hash: string, name: string, size: number, tags: string[], savePath: string, activeMs: number, resumedAt: number | null}>} */
  const torrents = new Map();

  const progressOf = (t) => Math.min(1, (t.activeMs + (t.resumedAt ? Date.now() - t.resumedAt : 0)) / durationMs);

  function materialize(t) {
    if (!sampleFile || t.materialized || !isAbsolute(t.savePath)) return;
    const dir = join(t.savePath, t.name);
    const base = t.name.replace(/\s+/g, ".");
    mkdirSync(dir, { recursive: true });
    copyFileSync(sampleFile, join(dir, `${base}.mp4`));
    // Releases often ship subtitles; include one so the organizer and player have something to show.
    writeFileSync(
      join(dir, `${base}.en.srt`),
      "1\r\n00:00:01,000 --> 00:00:05,000\r\n(Mock subtitle) The first line.\r\n\r\n2\r\n00:00:06,000 --> 00:00:12,000\r\n(Mock subtitle) The second line.\r\n",
    );
    t.materialized = true;
  }

  function info(t) {
    const progress = progressOf(t);
    const paused = t.resumedAt === null;
    const done = progress >= 1;
    if (done) materialize(t);
    const state = done
      ? paused ? (stopStart ? "stoppedUP" : "pausedUP") : "uploading"
      : paused ? (stopStart ? "stoppedDL" : "pausedDL") : "downloading";
    const speed = !done && !paused ? Math.round((t.size / durationMs) * 1000) : 0;
    return {
      hash: t.hash,
      name: t.name,
      progress,
      dlspeed: speed,
      eta: speed ? Math.round(((1 - progress) * t.size) / speed) : 8640000,
      state,
      size: t.size,
      total_size: t.size,
      content_path: sampleFile && isAbsolute(t.savePath) ? join(t.savePath, t.name) : `${t.savePath}/${t.name}`,
      save_path: t.savePath,
      tags: t.tags.join(", "),
    };
  }

  function pause(hash) {
    const t = torrents.get(hash);
    if (t && t.resumedAt !== null) {
      t.activeMs += Date.now() - t.resumedAt;
      t.resumedAt = null;
    }
  }
  function resume(hash) {
    const t = torrents.get(hash);
    if (t && t.resumedAt === null) t.resumedAt = Date.now();
  }

  async function readForm(req) {
    const request = new Request("http://mock", {
      method: "POST",
      headers: { "content-type": req.headers["content-type"] ?? "application/x-www-form-urlencoded" },
      body: Readable.toWeb(req),
      duplex: "half",
    });
    return request.formData();
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const path = url.pathname.replace(/^\/api\/v2\//, "");
    const send = (status, body, type = "text/plain") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };

    if (path === "auth/login") {
      const form = await readForm(req);
      if (form.get("username") !== username || form.get("password") !== password) return send(200, "Fails.");
      const sid = randomBytes(16).toString("hex");
      sessions.add(sid);
      res.setHeader("Set-Cookie", `SID=${sid}; HttpOnly; path=/`);
      return send(200, "Ok.");
    }

    const sid = req.headers.cookie?.match(/SID=([^;]+)/)?.[1];
    if (username && !(sid && sessions.has(sid))) return send(403, "Forbidden");

    const hashesFrom = (form) => String(form.get("hashes") ?? "").split("|").filter(Boolean);

    switch (path) {
      case "app/version":
        return send(200, "v5.0.4");
      case "app/webapiVersion":
        return send(200, apiVersion);
      case "torrents/add": {
        const form = await readForm(req);
        const source = String(form.get("urls") ?? "");
        if (!source) return send(200, "Fails.");
        const hash =
          source.match(/xt=urn:btih:([a-z0-9]{40})/i)?.[1]?.toLowerCase() ??
          createHash("sha1").update(source).digest("hex");
        const name = (source.startsWith("magnet:") && new URL(source).searchParams.get("dn")) || `Torrent ${hash.slice(0, 8)}`;
        torrents.set(hash, {
          hash,
          name,
          size: 1_000_000_000 + (parseInt(hash.slice(0, 6), 16) % 3_000_000_000),
          tags: String(form.get("tags") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
          savePath: String(form.get("savepath") || "/downloads"),
          activeMs: 0,
          resumedAt: Date.now(),
        });
        return send(200, "Ok.");
      }
      case "torrents/info": {
        const hashes = url.searchParams.get("hashes")?.split("|");
        const tag = url.searchParams.get("tag");
        const list = [...torrents.values()]
          .filter((t) => !hashes || hashes.includes(t.hash))
          .filter((t) => !tag || t.tags.includes(tag))
          .map(info);
        return send(200, list, "application/json");
      }
      case stopStart ? "torrents/stop" : "torrents/pause":
        hashesFrom(await readForm(req)).forEach(pause);
        return send(200, "");
      case stopStart ? "torrents/start" : "torrents/resume":
        hashesFrom(await readForm(req)).forEach(resume);
        return send(200, "");
      case "torrents/delete":
        hashesFrom(await readForm(req)).forEach((h) => torrents.delete(h));
        return send(200, "");
      default:
        return send(404, "Not Found");
    }
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actualPort = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    torrents,
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  // Flags work the same in bash, zsh, PowerShell and cmd (unlike VAR=value prefixes):
  //   pnpm mock:qbittorrent --sample data/sample.mp4 --duration 20000
  const { values } = parseArgs({
    options: { port: { type: "string" }, duration: { type: "string" }, sample: { type: "string" } },
  });
  const port = Number(values.port ?? process.env.MOCK_QBIT_PORT ?? 8089);
  const durationMs = Number(values.duration ?? process.env.MOCK_QBIT_DURATION_MS ?? 60_000);
  const sample = values.sample ?? process.env.MOCK_QBIT_SAMPLE;
  const sampleFile = sample ? resolve(sample) : undefined;
  if (sampleFile && !existsSync(sampleFile)) {
    console.error(`Sample video not found: ${sampleFile}`);
    process.exit(1);
  }
  const mock = await startMockQbittorrent({ port, durationMs, sampleFile });
  console.log(`Mock qBittorrent on ${mock.url} (username "admin", password "adminadmin"); downloads take ${durationMs / 1000}s`);
  if (sampleFile) console.log(`Finished downloads are written to the save folder as copies of ${sampleFile}`);
}
