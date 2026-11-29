// The other side of `pnpm test:vpn` (scripts/test-vpn.mjs), in its own container on both test networks: a
// seeder, a tracker (HTTP and UDP) and a "honeypot" peer address, each recording which address every connection
// and announce came from. The engine's container asks it what it saw over a small HTTP API.
import { createHash, randomBytes } from "node:crypto";
import dgram from "node:dgram";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import WebTorrent from "webtorrent";

const PEER_PORT = 6881;
const TRACKER_PORT = 8000;
const HONEYPOT_PORT = 7001;
const CONTROL_PORT = 7000;

const seen = { peers: [], tracker: [], honeypot: [] };
const ip = (address) => String(address ?? "").replace(/^::ffff:/, "");

// The tracker server comes with WebTorrent: bittorrent-tracker, a dependency of its torrent-discovery (pnpm puts
// each package's dependencies next to it).
const webtorrentDir = realpathSync(dirname(fileURLToPath(import.meta.resolve("webtorrent"))));
const discoveryDir = realpathSync(join(webtorrentDir, "..", "torrent-discovery"));
const { default: Tracker } = await import(pathToFileURL(join(discoveryDir, "..", "bittorrent-tracker", "server.js")).href);
const tracker = new Tracker({
  http: true,
  udp: true,
  ws: false,
  stats: false,
  filter: (_infoHash, params, cb) => {
    seen.tracker.push({ type: params.type, ip: ip(params.ip) });
    cb(null);
  },
});
tracker.on("warning", () => {});
await new Promise((resolve) => tracker.listen(TRACKER_PORT, resolve));

// Somewhere for the engine to be tempted to connect to over the other network: TCP, and UDP for uTP (which
// WebTorrent tries first when it isn't bound).
net
  .createServer((socket) => {
    seen.honeypot.push(ip(socket.remoteAddress));
    socket.destroy();
  })
  .listen(HONEYPOT_PORT);
dgram
  .createSocket("udp4")
  .on("message", (_message, from) => seen.honeypot.push(ip(from.address)))
  .bind(HONEYPOT_PORT);

const seeder = new WebTorrent({ dht: false, lsd: false, natUpnp: false, natPmp: false, utp: false, torrentPort: PEER_PORT });
seeder.on("error", (err) => console.error(err));
// Slow enough that the test can pull the connection out mid-download.
seeder.throttleUpload(256 * 1024);
await new Promise((resolve) => seeder.once("listening", resolve));

const dir = "/tmp/seed/VPN Test 2024";
mkdirSync(dir, { recursive: true });
const movie = randomBytes(4 * 1024 * 1024 + 123);
writeFileSync(join(dir, "VPN Test 2024.mkv"), movie);
writeFileSync(join(dir, "info.txt"), "hello");
const torrent = await new Promise((resolve) => seeder.seed(dir, { announce: [] }, resolve));
torrent.on("wire", (wire) => seen.peers.push(ip(wire.remoteAddress)));

const info = {
  infoHash: torrent.infoHash,
  peerPort: PEER_PORT,
  sha256: createHash("sha256").update(movie).digest("hex"),
  file: "VPN Test 2024.mkv",
};

createServer((req, res) => {
  const reply = (body) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  if (req.url === "/info") return reply(info);
  if (req.url === "/seen") return reply(seen);
  if (req.url === "/reset" && req.method === "POST") {
    for (const list of Object.values(seen)) list.length = 0;
    return reply({ ok: true });
  }
  res.writeHead(404).end();
}).listen(CONTROL_PORT, () => console.log(`peer ready: ${torrent.infoHash}`));
