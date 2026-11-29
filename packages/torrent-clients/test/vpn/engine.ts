// `pnpm test:vpn` (scripts/test-vpn.mjs), in the engine's container: two networks, "tunnel" standing in for a
// VPN's connection and "lan" for the normal one. With torrents bound to the tunnel, the peer container must only
// ever see the tunnel address (peers, HTTP and UDP trackers, a peer address on the LAN side), and taking the
// tunnel's address away must stop everything until it's back (addendum 3).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { EngineProcess, type SavedTorrent, type TorrentStore } from "../../src/engine/index.js";

const TUNNEL = process.env.VPN_TUNNEL_ADDRESS!;
const LAN = process.env.VPN_LAN_ADDRESS!;
const PEER_TUNNEL = process.env.VPN_PEER_TUNNEL!;
const PEER_LAN = process.env.VPN_PEER_LAN!;
const control = `http://${PEER_LAN}:7000`;
const root = mkdtempSync(join(tmpdir(), "hl-vpn-"));

type Seen = { peers: string[]; tracker: { type: string; ip: string }[]; honeypot: string[] };
const seen = async () => (await (await fetch(`${control}/seen`)).json()) as Seen;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, check: () => Promise<boolean>, ms: number) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what} (the peer saw ${JSON.stringify(await seen())})`);
    await sleep(250);
  }
}
function check(ok: unknown, what: string) {
  if (!ok) throw new Error(`Failed: ${what}`);
  console.log(`  ok: ${what}`);
}
class MemoryStore implements TorrentStore {
  rows = new Map<string, SavedTorrent>();
  async all() {
    return [...this.rows.values()];
  }
  async save(t: SavedTorrent) {
    this.rows.set(t.infoHash, t);
  }
  async remove(h: string) {
    this.rows.delete(h);
  }
}

const tunnel = Object.entries(networkInterfaces()).find(([, list]) => list?.some((a) => a.address === TUNNEL))?.[0];
if (!tunnel) throw new Error(`No connection has ${TUNNEL}`);
const info = (await (await fetch(`${control}/info`)).json()) as { infoHash: string; peerPort: number; sha256: string; file: string };
const magnet = (peers: string[], trackers: string[]) =>
  `magnet:?xt=urn:btih:${info.infoHash}&dn=VPN+Test+2024` +
  peers.map((p) => `&x.pe=${p}`).join("") +
  trackers.map((t) => `&tr=${encodeURIComponent(t)}`).join("");
// Everything on the LAN side: what must never see the LAN address once bound.
const bait = { peers: [`${PEER_LAN}:7001`], trackers: [`http://${PEER_LAN}:8000/announce`, `udp://${PEER_LAN}:8000`] };
const options = { previewRoot: join(root, "preview"), discovery: "public" as const, metadataTimeoutMs: 60_000, saveEveryMs: 500 };

console.log(`Engine container: tunnel ${TUNNEL} on ${tunnel}, lan ${LAN}; peer ${PEER_TUNNEL} / ${PEER_LAN}`);

// 1. Control: unbound, the LAN side sees the LAN address. Proves the checks below can see a leak.
console.log("Unbound (control):");
{
  const engine = new EngineProcess({ ...options });
  await engine.addDownload({ source: magnet(bait.peers, bait.trackers), path: join(root, "control"), tags: [] });
  await until("the LAN side to see the engine", async () => {
    const s = await seen();
    return s.honeypot.includes(LAN) && s.tracker.some((t) => t.type === "udp" && t.ip === LAN) && s.tracker.some((t) => t.type === "http" && t.ip === LAN);
  }, 30_000);
  check(true, "the honeypot and both trackers saw the LAN address");
  await engine.close();
  await fetch(`${control}/reset`, { method: "POST" });
}

// 2. Bound to the tunnel.
console.log(`Bound to ${tunnel}:`);
const engine = new EngineProcess({ ...options, store: new MemoryStore(), network: tunnel, checkEveryMs: 500 });
try {
  await engine.restore();
  await engine.addDownload({
    source: magnet([`${PEER_TUNNEL}:${info.peerPort}`, ...bait.peers], [...bait.trackers, `http://${PEER_TUNNEL}:8000/announce`, `udp://${PEER_TUNNEL}:8000`]),
    path: join(root, "bound"),
    tags: [],
  });
  const download = async () => (await engine.downloads())[0]!;
  await until("the download to get going", async () => (await download()).progress > 0.15, 60_000);
  const status = await engine.status();
  check(status.network?.name === tunnel && status.network.address === TUNNEL && status.network.up, `status shows ${tunnel} up at ${TUNNEL}`);
  check(status.port !== null && status.suspended === null, `listening on port ${status.port}, nothing paused`);

  // The kill switch: the tunnel loses its address.
  execFileSync("ip", ["addr", "flush", "dev", tunnel]);
  await until("the kill switch", async () => (await engine.status()).suspended !== null, 5_000);
  const paused = await download();
  check(paused.state === "paused" && paused.suspended && paused.peers === 0 && !paused.error, "the download shows as paused (not failed), no peers");
  const before = await seen();
  const progress = paused.progress;
  await sleep(4_000);
  const after = await seen();
  check((await download()).progress === progress, "nothing downloads while the tunnel is down");
  check(
    after.peers.length === before.peers.length && after.tracker.length === before.tracker.length && after.honeypot.length === before.honeypot.length,
    "nothing reaches the peer while the tunnel is down",
  );
  check((await engine.status()).network?.up === false, "status shows the connection down");

  execFileSync("ip", ["addr", "add", `${TUNNEL}/24`, "dev", tunnel]);
  await until("the download to finish after the tunnel is back", async () => (await download()).state === "seeding", 90_000);
  check((await engine.status()).suspended === null, "the kill switch let go");
  const done = await download();
  const sha = createHash("sha256").update(readFileSync(join(done.contentPath!, info.file))).digest("hex");
  check(sha === info.sha256, "the file is complete and correct");

  const s = await seen();
  const sources = [...s.peers, ...s.honeypot, ...s.tracker.map((t) => t.ip)];
  console.log(`  peer saw: ${JSON.stringify(s)}`);
  check(sources.length > 0 && sources.every((a) => a === TUNNEL), `every connection and announce came from ${TUNNEL}`);
  check(s.peers.includes(TUNNEL), "the seeder saw the tunnel address");
  check(s.tracker.some((t) => t.type === "http") && s.tracker.some((t) => t.type === "udp"), "HTTP and UDP announces went through the tunnel");
} finally {
  await engine.close();
}
console.log("VPN binding test passed.");
process.exit(0);
