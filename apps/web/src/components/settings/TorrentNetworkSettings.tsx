import { useState, type FormEvent } from "react";
import { DOWNLOAD_CLIENT_LABELS } from "@hivelive/shared";
import { Button, FormAlert, SelectField } from "../ui";
import { useDownloadClientSettings, useSaveTorrentNetwork, useTorrentNetwork } from "../../hooks/useDownloads";

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * Which network connection torrent traffic may use, such as a VPN's (addendum 3), and what HiveLive knows about it
 * locally. With qBittorrent or Transmission in use, it covers streaming only: they have their own setting.
 */
export function TorrentNetworkSettings() {
  const { data, isPending } = useTorrentNetwork();
  const client = useDownloadClientSettings().data?.client;
  const externalClient = client && client.type !== "builtin" ? DOWNLOAD_CLIENT_LABELS[client.type] : null;
  const save = useSaveTorrentNetwork();
  const [choice, setChoice] = useState<string | null>(null);
  const [savedText, setSavedText] = useState("");
  const saved = data?.network ?? "";
  const value = choice ?? saved;
  const status = data?.status;
  const connections = data?.connections ?? [];
  const missing = saved && !connections.some((c) => c.name === saved);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSavedText("");
    save.mutate(
      { network: value || null },
      {
        onSuccess: () => {
          setChoice(null);
          setSavedText(value ? `Saved. Torrents use only ${value} now.` : "Saved. Torrents use any connection now.");
        },
      },
    );
  }

  return (
    <section aria-labelledby="network-heading" className="space-y-4">
      <div>
        <h2 id="network-heading" className="text-lg font-semibold">
          Network connection for torrents
        </h2>
        <p className="text-sm text-zinc-400">
          {externalClient
            ? `Streaming from search results uses only this connection. ${externalClient} has its own setting for its downloads.`
            : "Downloads, seeding and streaming use only this connection. Metadata, subtitles, artwork and indexers stay on the normal one."}
        </p>
      </div>

      {isPending || !data ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
          <SelectField
            label="Network connection"
            value={value}
            onChange={(e) => {
              setChoice(e.target.value);
              setSavedText("");
            }}
            hint="Choose your VPN's connection (for example WireGuard, tun0 or utun3). If it goes down, torrents pause until it's back: nothing falls back to your normal connection."
          >
            <option value="">Any connection</option>
            {connections.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} ({c.address ?? "no IPv4 address"})
              </option>
            ))}
            {missing && <option value={saved}>{saved} (not found)</option>}
          </SelectField>

          {status && (
            <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-zinc-500">Connection</dt>
              <dd>
                {status.network
                  ? `${status.network.name}: ${status.network.up ? `up, ${status.network.address}` : "down"}`
                  : "Any (not bound)"}
              </dd>
              <dt className="text-zinc-500">Kill switch</dt>
              <dd className={status.suspended ? "text-amber-300" : undefined}>
                <span role="status">
                  {status.suspended
                    ? `Torrents paused${status.suspendedAt ? ` since ${time(status.suspendedAt)}` : ""}. ${status.suspended}`
                    : status.network
                      ? "Ready; nothing paused"
                      : "Off (no connection chosen)"}
                </span>
              </dd>
              <dt className="text-zinc-500">Listening port</dt>
              <dd>{status.port ?? "Not listening yet"}</dd>
            </dl>
          )}

          <p className="text-xs text-zinc-500">
            Use a VPN that carries all traffic (most do by default). While a connection is chosen, uTP and WebRTC peers
            are off, and tracker names are still looked up through this machine's DNS. HiveLive only shows what this
            machine knows: it never asks an outside service for your address.
          </p>

          {savedText && (
            <p role="status" className="text-sm text-emerald-300">
              {savedText}
            </p>
          )}
          {save.error && <FormAlert>{save.error.message}</FormAlert>}
          <div className="flex justify-end">
            <Button type="submit" disabled={save.isPending || value === saved}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
