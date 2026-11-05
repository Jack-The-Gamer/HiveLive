import { IndexerError, type AdapterQuery, type IndexerAdapter, type IndexerConnection, type RawResult } from "@hivelive/indexer-adapters";
import { PluginError, type PluginManager } from "@hivelive/plugins";
import { INDEXER_PLUGIN_PREFIX, pluginResultSchema, type PluginIndexerConfig, type PluginSearchQuery } from "@hivelive/shared";

const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

/** Rejects when the search's own timeout fires, so a slow plugin can't hold up the whole search. */
function withSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new IndexerError("Timed out waiting for the plugin"));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * An indexer plugin (blueprint §11) behind the same IndexerAdapter interface as Jackett and Prowlarr. It may
 * reach its declared hosts plus the address the admin configured. Results that don't match the documented
 * shape switch the plugin off, since nothing useful can come of them.
 */
export class PluginIndexerAdapter implements IndexerAdapter {
  readonly type: `plugin:${string}`;

  constructor(
    private readonly plugins: PluginManager,
    private readonly pluginId: string,
  ) {
    this.type = `${INDEXER_PLUGIN_PREFIX}${pluginId}`;
  }

  private async call<T>(method: string, args: unknown[], conn: IndexerConnection, signal?: AbortSignal): Promise<T> {
    const host = hostOf(conn.baseUrl);
    try {
      return await withSignal(this.plugins.call<T>(this.pluginId, method, args, { extraHosts: host ? [host] : [] }), signal);
    } catch (err) {
      if (err instanceof PluginError) throw new IndexerError(err.disabled ? `Plugin switched off: ${err.message}` : err.message);
      throw err;
    }
  }

  async search(query: AdapterQuery, conn: IndexerConnection): Promise<RawResult[]> {
    const q: PluginSearchQuery = { text: query.text, type: query.type };
    const config: PluginIndexerConfig = { baseUrl: conn.baseUrl, apiKey: conn.apiKey };
    const raw = await this.call<unknown>("search", [q, config], conn, query.signal);
    if (!Array.isArray(raw)) {
      await this.plugins.disable(this.pluginId, "search() didn't return a list of results");
      throw new IndexerError("Plugin switched off: search() didn't return a list of results");
    }
    const results: RawResult[] = [];
    for (const [i, item] of raw.slice(0, 500).entries()) {
      const parsed = pluginResultSchema.safeParse(item);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        const reason = `search() returned a result HiveLive can't read (result ${i + 1}, ${issue.path.join(".") || "item"}: ${issue.message})`;
        await this.plugins.disable(this.pluginId, reason);
        throw new IndexerError(`Plugin switched off: ${reason}`);
      }
      const r = parsed.data;
      if (!r.magnetUri && !r.downloadUrl) continue; // nothing to download
      results.push({ ...r, infoHash: r.infoHash?.toLowerCase() });
    }
    return results;
  }

  async testConnection(conn: IndexerConnection, signal?: AbortSignal): Promise<void> {
    const ok = await this.call<unknown>("testConnection", [{ baseUrl: conn.baseUrl, apiKey: conn.apiKey }], conn, signal);
    if (ok === false) throw new IndexerError("The plugin says the connection doesn't work");
  }
}
