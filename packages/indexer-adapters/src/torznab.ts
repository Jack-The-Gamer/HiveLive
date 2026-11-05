import { XMLParser } from "fast-xml-parser";
import { TORZNAB_CATEGORIES, type IndexerType } from "@hivelive/shared";
import { fetchText, infoHashFromMagnet, toInt, toIso } from "./http.js";
import { IndexerError, type AdapterQuery, type IndexerAdapter, type IndexerConnection, type RawResult } from "./types.js";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  // Keep every value a string: a title like "1917" must not become a number.
  parseTagValue: false,
  isArray: (name) => name === "item" || name === "torznab:attr",
});

type XmlNode = Record<string, unknown>;

function text(node: unknown): string | undefined {
  if (typeof node === "string") return node;
  if (node && typeof node === "object" && "#text" in node) return String((node as XmlNode)["#text"]);
  return undefined;
}

function throwIfError(doc: XmlNode): void {
  const error = doc.error as XmlNode | undefined;
  if (error) {
    const description = String(error["@_description"] ?? "unknown error");
    throw new IndexerError(`The indexer returned an error: ${description}`);
  }
}

/** Parses a Torznab RSS response into raw results. */
export function parseTorznab(xml: string): RawResult[] {
  let doc: XmlNode;
  try {
    doc = parser.parse(xml) as XmlNode;
  } catch {
    throw new IndexerError("The indexer sent a response that isn't valid Torznab XML");
  }
  throwIfError(doc);

  const channel = (doc.rss as XmlNode | undefined)?.channel as XmlNode | undefined;
  if (!channel) throw new IndexerError("The indexer sent a response that isn't a Torznab feed");
  const items = (channel.item as XmlNode[] | undefined) ?? [];

  return items.map((item): RawResult => {
    const attrs = new Map<string, string[]>();
    for (const a of (item["torznab:attr"] as XmlNode[] | undefined) ?? []) {
      const name = String(a["@_name"]).toLowerCase();
      attrs.set(name, [...(attrs.get(name) ?? []), String(a["@_value"])]);
    }
    const attr = (name: string) => attrs.get(name)?.[0];

    const enclosure = item.enclosure as XmlNode | undefined;
    const link = (enclosure?.["@_url"] as string | undefined) ?? text(item.link);
    const magnetUri = attr("magneturl") ?? (link?.startsWith("magnet:") ? link : undefined);
    const seeders = toInt(attr("seeders"));
    const peers = toInt(attr("peers"));
    const title = text(item.title) ?? "Untitled";

    return {
      guid: text(item.guid) ?? link ?? title,
      title,
      sizeBytes: toInt(attr("size") ?? text(item.size) ?? enclosure?.["@_length"]),
      seeders,
      leechers: Math.max(0, peers - seeders),
      infoHash: attr("infohash")?.toLowerCase() ?? infoHashFromMagnet(magnetUri),
      magnetUri,
      downloadUrl: link && !link.startsWith("magnet:") ? link : undefined,
      publishedAt: toIso(text(item.pubDate)),
      categories: (attrs.get("category") ?? []).map(Number).filter(Number.isFinite),
      sourceName: text(item.jackettindexer),
    };
  });
}

/** Torznab over HTTP. `endpointFor` maps the user's base URL to the Torznab API URL. */
export class TorznabAdapter implements IndexerAdapter {
  constructor(
    readonly type: IndexerType,
    private readonly endpointFor: (baseUrl: string) => string,
  ) {}

  private url(conn: IndexerConnection, params: Record<string, string>): URL {
    const url = new URL(this.endpointFor(conn.baseUrl));
    url.searchParams.set("apikey", conn.apiKey);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url;
  }

  async search(query: AdapterQuery, conn: IndexerConnection): Promise<RawResult[]> {
    const params: Record<string, string> = { t: "search", q: query.text, limit: "100" };
    const cats = TORZNAB_CATEGORIES[query.type];
    if (cats.length) params.cat = cats.join(",");
    return parseTorznab(await fetchText(this.url(conn, params), { signal: query.signal }));
  }

  async testConnection(conn: IndexerConnection, signal?: AbortSignal): Promise<void> {
    const xml = await fetchText(this.url(conn, { t: "caps" }), { signal });
    let doc: XmlNode;
    try {
      doc = parser.parse(xml) as XmlNode;
    } catch {
      throw new IndexerError("That URL didn't return Torznab XML. Check the address.");
    }
    throwIfError(doc);
    if (!doc.caps) throw new IndexerError("That URL didn't return Torznab capabilities. Check the address.");
  }
}

export const jackettAdapter = new TorznabAdapter(
  "jackett",
  (base) => `${base}/api/v2.0/indexers/all/results/torznab/api`,
);

/** Generic Torznab: the user supplies the full endpoint URL (usually ending in /api). */
export const torznabAdapter = new TorznabAdapter("torznab", (base) => base);
