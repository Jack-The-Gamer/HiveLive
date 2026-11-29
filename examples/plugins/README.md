# HiveLive plugins

Plugins add indexers and notification channels that HiveLive doesn't have built in (blueprint §11). This folder has two working examples:

- [`torznab-search`](torznab-search/): an indexer plugin that searches one Torznab endpoint.
- [`gotify`](gotify/): a notification plugin that posts to a Gotify server.

## Installing

1. In **Settings → Plugins**, click **Install from file** and choose the plugin's `.zip` (an admin only). Or copy the plugin's folder into HiveLive's plugins folder (`PLUGINS_DIR`, by default `data/plugins`, or `/data/plugins` in Docker) and click **Refresh**; the folder name must match the plugin's `id`.
2. Turn the plugin on. Plugins start switched off.
3. Use it:
   - **Indexer plugins** appear as a type when you add an indexer (Settings → Indexers).
   - **Notification plugins** appear under **Send to** in Settings → Notifications, for every user.

**Updating:** install the newer `.zip` the same way. If the new version reaches different hosts (`allowedHosts`) or is a different kind of plugin, it's switched off until you turn it on again.

**Removing:** **Remove** next to the plugin (or delete its folder). An indexer plugin can't be removed while an indexer uses it.

### Making the .zip

Zip the plugin's folder (or just its files): `manifest.json` must be at the top of the zip or inside its one folder. HiveLive accepts up to 2 MB zipped and 5 MB unpacked, at most 50 files, and only `.js`, `.cjs`, `.mjs`, `.json`, `.md` and `.txt` files plus README, LICENSE, NOTICE and CHANGELOG. Paths with `..`, absolute paths and backslashes are refused.

Only install plugins you trust. Each runs isolated (see below), but the isolation is meant to stop mistakes, not to guarantee safety against a plugin written to do harm.

## Writing one

A plugin is a folder with `manifest.json` and one JavaScript file.

```json
{
  "id": "my-indexer",
  "name": "My indexer",
  "kind": "indexer",
  "version": "1.0.0",
  "description": "Shown in Settings → Plugins.",
  "entry": "index.js",
  "allowedHosts": ["api.example.com", "*.cdn.example.com"]
}
```

- **`kind`:** `indexer` or `notification` (`metadata` is reserved for later).
- **`allowedHosts`:** every host the plugin may fetch from. `*.example.com` covers subdomains.
  - An indexer plugin may also reach the URL the admin types when adding the indexer.
  - A notification plugin may also reach any `url` field its users fill in, with the same checks as webhooks: not this server (localhost) and not link-local addresses.
- **`needsApiKey`** (indexers, default `true`): set `false` if the source needs no key.
- **`configFields`** (notifications): what each user fills in. Each has a `key`, `label`, `type` (`text`, `secret` or `url`), `required` (default `true`) and an optional `hint`.

The entry file sets `module.exports`:

```js
// Indexer plugins
module.exports = {
  async testConnection(config) {},          // config: { baseUrl, apiKey }; throw to report a problem
  async search(query, config) { return []; } // query: { text, type: "all" | "movie" | "tv" | "anime" }
};

// Notification plugins
module.exports = {
  async send(message, config) {},           // message: { title, body, url }; config: the user's configFields
};
```

Search results look like this (only `guid` and `title` are required, and each result needs a `magnetUri` or `downloadUrl`):

```js
{ guid, title, sizeBytes, seeders, leechers, infoHash, magnetUri, downloadUrl, publishedAt, categories, sourceName }
```

## The sandbox

Each enabled plugin runs in its own worker thread, inside a JavaScript context with no Node APIs:

- **Not available:** `require`, `process`, `Buffer`, file access, `eval` or `new Function`.
- **Available:** `fetch` (text responses up to 10 MB; redirects come back to you rather than being followed), `Headers`, `URLSearchParams`, `console`, `sleep(ms)` and `setTimeout`.
- **Bundling:** bundle any libraries into the one file, for example with `esbuild --bundle --format=cjs --platform=neutral`.

Arguments and results are passed as JSON.

HiveLive switches a plugin off, and shows why in Settings, when it:
- takes longer than 15 seconds to answer
- crashes or runs out of memory (64 MB)
- fails to load
- is missing a function HiveLive needs
- reaches for a host it didn't declare
- returns results in the wrong shape

Errors a plugin throws itself, such as "the indexer is down", are shown to the user like any other error, and the plugin stays on.
