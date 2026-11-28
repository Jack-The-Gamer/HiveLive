import { Check, Copy } from "lucide-react";
import { useState } from "react";
import type { P2pIndexSettingsView, P2pSettingsUpdate } from "@hivelive/shared";
import { useP2pSettings, usePublishP2pIndex, useSaveP2pSettings } from "../../hooks/useP2pIndex";
import { useLibrary } from "../../hooks/useLibrary";
import { Button, FormAlert, SelectField, Switch, TextField } from "../ui";

/** Admin controls for the opt-in P2P index (blueprint addendum 1). */
export function P2pIndexSettings() {
  const { data } = useP2pSettings();
  const save = useSaveP2pSettings();
  const publish = usePublishP2pIndex();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const form = draft ?? (data ? fromView(data) : null);

  if (!data || !form) {
    return (
      <section aria-labelledby="p2p-heading" className="space-y-4">
        <h2 id="p2p-heading" className="text-lg font-semibold">
          P2P index
        </h2>
        <p className="text-sm text-zinc-400">Loading…</p>
      </section>
    );
  }

  const update = (patch: Partial<Draft>) => setDraft({ ...form, ...patch });
  const payload = (): P2pSettingsUpdate => ({
    contribute: form.contribute,
    paused: form.paused,
    scope: form.scope,
    libraryItemIds: form.libraryItemIds,
    acceptRemote: form.acceptRemote,
    coordinatorUrl: form.coordinatorUrl,
    ...(keyDraft.trim() ? { networkKey: keyDraft.trim() } : {}),
  });

  return (
    <section aria-labelledby="p2p-heading" className="space-y-4">
      <div>
        <h2 id="p2p-heading" className="text-lg font-semibold">
          P2P index
        </h2>
        <p className="text-sm text-zinc-400">
          An optional second source for search, built from libraries people choose to share. HiveLive stores titles and torrent
          ids here, never the video files, and never an account name. Nothing is shared until you turn this on.
        </p>
      </div>

      <div className="space-y-5 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="font-medium">Contribute to the index</p>
            <p className="text-sm text-zinc-400">
              {form.contribute ? "On" : "Off"}. Lists the selected library and asks your download client to keep seeding it.
            </p>
          </div>
          <Switch checked={form.contribute} onChange={(contribute) => update({ contribute })} label="Contribute to the index" />
        </div>

        {form.contribute && (
          <>
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="font-medium">Pause seeding</p>
                <p className="text-sm text-zinc-400">
                  Pauses those torrents in the download client and stops telling the index you are seeding. The titles stay listed
                  until you turn contribution off.
                </p>
              </div>
              <Switch checked={form.paused} onChange={(paused) => update({ paused })} label="Pause seeding" />
            </div>

            <SelectField
              label="What to share"
              value={form.scope}
              onChange={(e) => update({ scope: e.target.value === "selected" ? "selected" : "all" })}
            >
              <option value="all">Entire library</option>
              <option value="selected">Selected titles</option>
            </SelectField>
            {form.scope === "selected" && (
              <TitlePicker ids={form.libraryItemIds} onChange={(libraryItemIds) => update({ libraryItemIds })} />
            )}
          </>
        )}

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="font-medium">Accept other HiveLive servers</p>
            <p className="text-sm text-zinc-400">
              Lets servers that have the network key publish and search here. This HiveLive still does not store video files.
            </p>
          </div>
          <Switch
            checked={form.acceptRemote}
            onChange={(acceptRemote) => update({ acceptRemote })}
            label="Accept other HiveLive servers"
          />
        </div>

        <TextField
          label="Coordinator URL"
          name="coordinatorUrl"
          value={form.coordinatorUrl}
          onChange={(e) => update({ coordinatorUrl: e.target.value })}
          placeholder="http://other-hivelive:8080"
          hint="Leave blank to keep the index on this server. Or enter another HiveLive's address and its network key."
          autoComplete="off"
        />

        <div className="space-y-2">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <TextField
                label="Network key"
                name="networkKey"
                value={keyDraft || data.networkKey || ""}
                onChange={(e) => setKeyDraft(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                hint="The same key on every HiveLive that shares this index. Paste one to join an index someone else runs."
              />
            </div>
            {data.networkKey && (
              <button
                type="button"
                className="mb-6 rounded-lg p-2.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                aria-label={copied ? "Network key copied" : "Copy network key"}
                onClick={async () => {
                  await navigator.clipboard.writeText(data.networkKey!);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? <Check className="size-4 text-emerald-400" /> : <Copy className="size-4" />}
              </button>
            )}
          </div>
          <Button
            type="button"
            variant="secondary"
            disabled={save.isPending}
            onClick={() => {
              if (window.confirm("Generate a new network key? Other servers will need the new one.")) {
                setKeyDraft("");
                save.mutate({ ...payload(), regenerateKey: true, networkKey: undefined });
              }
            }}
          >
            Generate a new key
          </Button>
        </div>

        <p className="text-sm text-zinc-400">
          Video moves peer to peer through your download client. Turn on protocol encryption there if you want those transfers
          encrypted. HiveLive does not see the file bytes.
        </p>

        <p className="text-sm text-zinc-300" role="status">
          {statusLine(data)}
        </p>
        {data.lastError && <FormAlert>{data.lastError}</FormAlert>}
        {save.error && <FormAlert>{save.error.message}</FormAlert>}
        {publish.error && <FormAlert>{publish.error.message}</FormAlert>}

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" disabled={publish.isPending || !form.contribute} onClick={() => publish.mutate()}>
            Publish now
          </Button>
          <Button
            type="button"
            disabled={save.isPending}
            onClick={() =>
              save.mutate(payload(), {
                onSuccess: (view) => {
                  setKeyDraft("");
                  setDraft(fromView(view));
                },
              })
            }
          >
            Save
          </Button>
        </div>
      </div>
    </section>
  );
}

function statusLine(data: P2pIndexSettingsView): string {
  if (!data.contribute && !data.acceptRemote && !data.coordinatorUrl) return "The index is off.";
  const when = data.lastSyncAt ? ` Last update ${new Date(data.lastSyncAt).toLocaleString()}.` : "";
  return `${data.publishedCount} listed, ${data.seedingCount} seeding from this server.${when}`;
}

interface Draft {
  contribute: boolean;
  paused: boolean;
  scope: "all" | "selected";
  libraryItemIds: string[];
  acceptRemote: boolean;
  coordinatorUrl: string;
}

function fromView(data: P2pIndexSettingsView): Draft {
  return {
    contribute: data.contribute,
    paused: data.paused,
    scope: data.scope,
    libraryItemIds: data.libraryItemIds,
    acceptRemote: data.acceptRemote,
    coordinatorUrl: data.coordinatorUrl ?? "",
  };
}

function TitlePicker({ ids, onChange }: { ids: string[]; onChange: (ids: string[]) => void }) {
  const { data: items, isPending } = useLibrary({ sort: "title" });
  if (isPending) return <p className="text-sm text-zinc-400">Loading the library…</p>;
  if (!items || items.length === 0) return <p className="text-sm text-zinc-400">Nothing in the library yet.</p>;
  const selected = new Set(ids);
  return (
    <ul className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-zinc-800 p-2">
      {items.map((item) => (
        <li key={item.id}>
          <label className="flex min-h-8 cursor-pointer items-center gap-3 rounded-md px-2 py-1 text-sm hover:bg-zinc-800/70">
            <input
              type="checkbox"
              className="size-4 accent-amber-400"
              checked={selected.has(item.id)}
              onChange={(e) => {
                const next = new Set(selected);
                if (e.target.checked) next.add(item.id);
                else next.delete(item.id);
                onChange([...next]);
              }}
            />
            <span>
              {item.title}
              {item.year ? <span className="text-zinc-500"> ({item.year})</span> : null}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}
