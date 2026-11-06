// A fake Torznab indexer for local development, so Search can be tried without Jackett/Prowlarr.
// Lists public-domain and Creative Commons films only. Info hashes are made up; nothing downloads.
// While `pnpm mock:seeder` runs, it also lists what that's seeding (search "seeded"), which really streams.
//
//   pnpm mock:indexer
//   Settings → Add indexer → Type "Torznab (generic)", URL http://127.0.0.1:9118/api, API key "dev-mock-key"
// Tests import startMockIndexer() instead.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MOCK_INDEXER_KEY = "dev-mock-key";
const GB = 1024 ** 3;
const DAY = 86_400_000;

const titles = [
  ["Night of the Living Dead 1968 1080p BluRay x264", 2000, 4.2, 310, 400],
  ["Night of the Living Dead 1968 720p WEB", 2000, 1.4, 45, 900],
  ["Night of the Living Dead 1968 Restored 2160p HDR", 2000, 18.5, 12, 60],
  ["Nosferatu 1922 Restored 1080p", 2000, 3.1, 88, 1200],
  ["The General 1926 Buster Keaton 1080p", 2000, 2.7, 64, 2000],
  ["Charade 1963 720p", 2000, 1.2, 23, 3000],
  ["His Girl Friday 1940 1080p", 2000, 2.9, 41, 1500],
  ["Plan 9 from Outer Space 1957 480p DVDRip", 2000, 0.7, 6, 4000],
  ["Big Buck Bunny 2008 2160p 60fps", 2000, 0.9, 520, 300],
  ["Big Buck Bunny 2008 1080p", 2000, 0.3, 240, 700],
  ["Sintel 2010 1080p", 2000, 0.6, 180, 650],
  ["Tears of Steel 2012 2160p", 2000, 6.3, 75, 500],
  ["Elephants Dream 2006 1080p", 2000, 0.4, 0, 5000],
  ["Cosmos Laundromat 2015 1080p", 2000, 0.8, 33, 200],
  // Pioneer One: a TV series released under Creative Commons (CC BY-NC-SA).
  ["Pioneer.One.S01E01.720p.WEB", 5000, 0.4, 52, 3600],
  ["Pioneer.One.S01E02.720p.WEB", 5000, 0.4, 41, 3500],
];

const now = Date.now();
const items = titles.map(([title, cat, gb, seeders, ageDays]) => {
  const infoHash = createHash("sha1").update(title).digest("hex");
  return {
    title,
    cat,
    size: Math.round(gb * GB),
    seeders,
    peers: seeders + Math.round(seeders / 4),
    infoHash,
    pubDate: new Date(now - ageDays * DAY).toUTCString(),
  };
});

/** What `pnpm mock:seeder` is sharing, as indexer items with real, streamable magnets. */
function seededItems() {
  const list = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "mock-seeder.json");
  if (!existsSync(list)) return [];
  try {
    return JSON.parse(readFileSync(list, "utf8")).map((s) => ({
      title: s.title,
      cat: 2000,
      size: s.size,
      seeders: 1,
      peers: 1,
      infoHash: s.infoHash,
      magnet: s.magnet,
      pubDate: new Date().toUTCString(),
    }));
  } catch {
    return [];
  }
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function feed(results) {
  const body = results
    .map(
      (i) => `<item>
  <title>${esc(i.title)}</title>
  <guid>mock-${i.infoHash}</guid>
  <link>${esc(i.magnet ?? `magnet:?xt=urn:btih:${i.infoHash}&dn=${encodeURIComponent(i.title)}`)}</link>
  <pubDate>${i.pubDate}</pubDate>
  <torznab:attr name="category" value="${i.cat}" />
  <torznab:attr name="size" value="${i.size}" />
  <torznab:attr name="seeders" value="${i.seeders}" />
  <torznab:attr name="peers" value="${i.peers}" />
  <torznab:attr name="infohash" value="${i.infoHash}" />
</item>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel><title>HiveLive mock indexer</title>
${body}
</channel></rss>`;
}

/**
 * @param {{ port?: number, seeded?: boolean, log?: boolean }} [options]
 *   seeded: also list what `pnpm mock:seeder` is sharing (default true).
 */
export function startMockIndexer(options = {}) {
  const { port = 0, seeded = true, log = false } = options;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    res.setHeader("Content-Type", "application/xml; charset=utf-8");

    if (url.pathname !== "/api") {
      res.statusCode = 404;
      return res.end(`<error code="404" description="Use /api" />`);
    }
    if (url.searchParams.get("apikey") !== MOCK_INDEXER_KEY) {
      return res.end(`<error code="100" description="Invalid API Key" />`);
    }
    if (url.searchParams.get("t") === "caps") {
      return res.end(`<caps><server title="HiveLive mock indexer" /><searching><search available="yes" /></searching></caps>`);
    }

    const words = (url.searchParams.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const cats = (url.searchParams.get("cat") ?? "").split(",").filter(Boolean).map(Number);
    const results = [...(seeded ? seededItems() : []), ...items].filter(
      (i) =>
        words.every((w) => i.title.toLowerCase().includes(w)) &&
        (cats.length === 0 || cats.some((c) => Math.floor(i.cat / 1000) === Math.floor(c / 1000))),
    );
    if (log) console.log(`search "${words.join(" ")}" → ${results.length} results`);
    res.end(feed(results));
  });
  return new Promise((resolveStart) => {
    server.listen(port, "127.0.0.1", () => {
      const { port: actual } = /** @type {import("node:net").AddressInfo} */ (server.address());
      resolveStart({
        url: `http://127.0.0.1:${actual}/api`,
        close: () => new Promise((r) => server.close(() => r(undefined))),
      });
    });
  });
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const mock = await startMockIndexer({ port: Number(process.env.MOCK_INDEXER_PORT ?? 9118), log: true });
  console.log(`Mock Torznab indexer on ${mock.url} (API key: ${MOCK_INDEXER_KEY})`);
}
