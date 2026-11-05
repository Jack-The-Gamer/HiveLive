// Shares local video files over BitTorrent, so preview streaming (Stream on a search result) can be tried
// without a real swarm. The mock indexer lists whatever this is seeding; search for "seeded".
//
//   pnpm mock:seeder                         seeds data/sample.mp4
//   pnpm mock:seeder path/to/a.mkv b.mp4     seeds those files
//   pnpm mock:seeder --speed 500             caps upload at 500 KB/s, to watch buffering
//
// Magnets carry this machine's address (x.pe=127.0.0.1:port), so no DHT or tracker is needed. Set
// PREVIEW_DISCOVERY=magnet-peers for the API to keep everything local (hivelive-dev-mocks does).
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import WebTorrent from "webtorrent";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Where the mock indexer looks for what's being seeded. */
export const SEEDED_LIST = join(root, "data", "mock-seeder.json");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { port: { type: "string" }, speed: { type: "string" } },
});
const files = (positionals.length ? positionals : ["data/sample.mp4"]).map((f) => resolve(f));
for (const f of files) {
  if (!existsSync(f)) {
    console.error(`Not found: ${f}\nMake a test video first (see README → "Trying it without Jackett or qBittorrent").`);
    process.exit(1);
  }
}

const speedKb = values.speed ? Number(values.speed) : 0;
const client = new WebTorrent({
  torrentPort: Number(values.port ?? 6890),
  dht: false,
  tracker: false,
  lsd: false,
  natUpnp: false,
  natPmp: false,
  ...(speedKb > 0 ? { uploadLimit: speedKb * 1024 } : {}),
});
await new Promise((resolve) => {
  client.once("listening", resolve);
  client.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${values.port ?? 6890} is in use (another seeder still running?). Use --port.`);
      process.exit(1);
    }
    console.warn(`Warning: ${err.message} (uTP may be off; TCP still works)`);
  });
});

const seeded = [];
for (const file of files) {
  const torrent = await new Promise((r) => client.seed(file, { announce: [] }, r));
  const title = `${basename(file, extname(file)).replace(/[._]+/g, " ")} seeded`;
  const magnet = `magnet:?xt=urn:btih:${torrent.infoHash}&dn=${encodeURIComponent(title)}&x.pe=127.0.0.1:${client.torrentPort}`;
  seeded.push({ title, magnet, infoHash: torrent.infoHash, size: statSync(file).size });
  console.log(`Seeding ${file}\n  ${magnet}`);
}
mkdirSync(dirname(SEEDED_LIST), { recursive: true });
writeFileSync(SEEDED_LIST, JSON.stringify(seeded, null, 2));
console.log(`\nListening on port ${client.torrentPort}${speedKb ? `, upload capped at ${speedKb} KB/s` : ""}. Search the mock indexer for "seeded". Ctrl+C to stop.`);

const stop = () => {
  rmSync(SEEDED_LIST, { force: true });
  client.destroy(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
