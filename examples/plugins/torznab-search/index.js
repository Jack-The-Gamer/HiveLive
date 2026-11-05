// Example indexer plugin for HiveLive: searches one Torznab endpoint (the URL and API key an admin enters when
// adding the indexer). Plugins run in a sandbox: no require or Node APIs; use fetch, URLSearchParams, console
// and sleep(ms). Bundle any libraries into this one file. See examples/plugins/README.md.

/** Torznab category per search type (Movies 2000, TV 5000, anime is usually TV/Anime 5070). */
const CATEGORIES = { movie: "2000", tv: "5000", anime: "5070" };

const decode = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : undefined;
};

const attr = (xml, name) => {
  const m = xml.match(new RegExp(`<torznab:attr[^>]*name="${name}"[^>]*value="([^"]*)"`));
  return m ? decode(m[1]) : undefined;
};

async function torznab(config, params) {
  const query = new URLSearchParams({ apikey: config.apiKey, ...params });
  const res = await fetch(`${config.baseUrl}?${query}`);
  if (!res.ok) throw new Error(`The Torznab endpoint answered ${res.status}`);
  const xml = await res.text();
  const error = xml.match(/<error[^>]*description="([^"]*)"/);
  if (error) throw new Error(`Torznab error: ${decode(error[1])}`);
  return xml;
}

module.exports = {
  /** Resolve (or return true) when the endpoint works; throw with a readable message when it doesn't. */
  async testConnection(config) {
    await torznab(config, { t: "caps" });
    return true;
  },

  /** query: { text, type: "all" | "movie" | "tv" | "anime" }; config: { baseUrl, apiKey }. */
  async search(query, config) {
    const params = { t: "search", q: query.text };
    if (CATEGORIES[query.type]) params.cat = CATEGORIES[query.type];
    const xml = await torznab(config, params);
    const items = xml.split("<item>").slice(1);
    return items.map((item) => {
      const link = tag(item, "link") ?? "";
      const enclosure = item.match(/<enclosure[^>]*url="([^"]*)"/);
      const url = decode(link || (enclosure ? enclosure[1] : ""));
      const hash = attr(item, "infohash");
      return {
        guid: tag(item, "guid") ?? url,
        title: tag(item, "title") ?? "Untitled",
        sizeBytes: Number(attr(item, "size") ?? tag(item, "size") ?? 0),
        seeders: Number(attr(item, "seeders") ?? 0),
        leechers: Math.max(0, Number(attr(item, "peers") ?? 0) - Number(attr(item, "seeders") ?? 0)),
        infoHash: hash && /^[a-f0-9]{40}$/i.test(hash) ? hash : undefined,
        magnetUri: url.startsWith("magnet:") ? url : undefined,
        downloadUrl: /^https?:/.test(url) ? url : undefined,
        publishedAt: tag(item, "pubDate"),
        categories: [...item.matchAll(/name="category" value="(\d+)"/g)].map((m) => Number(m[1])),
      };
    });
  },
};
