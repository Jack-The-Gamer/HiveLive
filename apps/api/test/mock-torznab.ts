import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface MockItem {
  title: string;
  infoHash: string;
  seeders: number;
  sizeBytes: number;
  /** Serve a magnet link instead of a .torrent URL. */
  magnet?: boolean;
}

/**
 * Minimal Torznab endpoint. Each API key serves its own item list, so one server
 * can stand in for several indexers. Unknown keys get a Torznab error, like Jackett.
 */
export async function startMockTorznab(itemsByKey: Record<string, MockItem[]>) {
  let searches = 0;

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const key = url.searchParams.get("apikey") ?? "";
    res.setHeader("Content-Type", "application/xml");

    const items = itemsByKey[key];
    if (!items) return res.end(`<error code="100" description="Invalid API Key" />`);
    if (url.searchParams.get("t") === "caps") return res.end(`<caps><server title="mock" /></caps>`);

    searches++;
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const matching = items.filter((i) => i.title.toLowerCase().includes(q));
    const xmlItems = matching
      .map(
        (i) => `<item>
          <title>${i.title}</title>
          <guid>${i.infoHash}</guid>
          <link>${i.magnet ? `magnet:?xt=urn:btih:${i.infoHash}&amp;dn=${encodeURIComponent(i.title)}` : `http://mock/dl?apikey=${key}&amp;id=${i.infoHash}`}</link>
          <pubDate>Mon, 03 Nov 2026 10:00:00 +0000</pubDate>
          <torznab:attr name="size" value="${i.sizeBytes}" />
          <torznab:attr name="seeders" value="${i.seeders}" />
          <torznab:attr name="peers" value="${i.seeders + 2}" />
          <torznab:attr name="infohash" value="${i.infoHash}" />
        </item>`,
      )
      .join("");
    res.end(`<rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel><title>mock</title>${xmlItems}</channel></rss>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/api`,
    get searchCount() {
      return searches;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
