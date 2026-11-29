import { useRef, useState } from "react";
import { FolderOpen, Puzzle, RefreshCw, TriangleAlert, Upload } from "lucide-react";
import type { PluginInstallResult, PluginStatus, PluginView } from "@hivelive/shared";
import { useInstallPlugin, usePlugins, useRemovePlugin, useSetPluginEnabled } from "../../hooks/usePlugins";
import { Badge, Button, FormAlert, Switch } from "../ui";

const STATUS: Record<PluginStatus, { label: string; tone: "neutral" | "amber" | "green" }> = {
  ready: { label: "On", tone: "green" },
  disabled: { label: "Off", tone: "neutral" },
  error: { label: "Switched off", tone: "amber" },
  unsupported: { label: "Not supported yet", tone: "neutral" },
  invalid: { label: "Can't load", tone: "amber" },
  missing: { label: "Folder missing", tone: "amber" },
};
const KIND: Record<PluginView["kind"], string> = { indexer: "Indexer", metadata: "Metadata", notification: "Notifications" };

function installedText({ plugin, updated, switchedOff }: PluginInstallResult): string {
  if (!updated) return `Installed ${plugin.name} ${plugin.version}. Switch it on below to use it.`;
  if (switchedOff) return `Updated ${plugin.name} to ${plugin.version}. It now reaches different hosts, so it's off until you switch it on again.`;
  return `Updated ${plugin.name} to ${plugin.version}.`;
}

function PluginRow({ plugin }: { plugin: PluginView }) {
  const setEnabled = useSetPluginEnabled();
  const remove = useRemovePlugin();
  const status = STATUS[plugin.status];
  const canToggle = plugin.enabled || plugin.status === "disabled" || plugin.status === "error";
  return (
    <li className="space-y-2 p-4">
      <div className="flex items-start gap-3">
        <Puzzle className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            {plugin.name}
            <span className="text-sm font-normal text-zinc-500">
              {KIND[plugin.kind]} · {plugin.version}
              {plugin.author ? ` · ${plugin.author}` : ""}
            </span>
            <Badge tone={status.tone}>{status.label}</Badge>
          </p>
          {plugin.description && <p className="text-sm text-zinc-400">{plugin.description}</p>}
          <p className="mt-1 text-xs text-zinc-500">
            {plugin.allowedHosts.length ? `Can reach: ${plugin.allowedHosts.join(", ")}` : "Can reach: only the addresses you give it"}
            {plugin.kind === "indexer" && plugin.allowedHosts.length > 0 && ", plus the indexer address you give it"}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {canToggle && (
            <Switch
              checked={plugin.enabled}
              onChange={(on) => setEnabled.mutate({ id: plugin.id, enabled: on })}
              disabled={setEnabled.isPending}
              label={plugin.enabled ? `Turn off ${plugin.name}` : `Turn on ${plugin.name}`}
            />
          )}
          <Button
            type="button"
            variant="ghost"
            className="px-2.5 py-1.5 text-sm"
            aria-label={`Remove ${plugin.name}`}
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm(`Remove ${plugin.name}? Its folder is deleted from the server.`)) remove.mutate(plugin.id);
            }}
          >
            Remove
          </Button>
        </div>
      </div>
      {plugin.error && (
        <p className="flex gap-2 rounded-lg bg-amber-400/10 p-2.5 text-sm text-amber-200/90">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            {plugin.error}
            {plugin.errorAt && <span className="text-amber-200/60"> ({new Date(plugin.errorAt).toLocaleString()})</span>}
            {plugin.status === "error" && " Turn it back on once it's fixed."}
          </span>
        </p>
      )}
      {setEnabled.error && <FormAlert>{setEnabled.error.message}</FormAlert>}
      {remove.error && <FormAlert>{remove.error.message}</FormAlert>}
    </li>
  );
}

/** Admin: installed plugins (blueprint §11). Install by uploading a plugin's .zip, or by copying its folder. */
export function PluginSettings() {
  const { data, error, refetch, isFetching } = usePlugins();
  const install = useInstallPlugin();
  const fileInput = useRef<HTMLInputElement>(null);
  const [installed, setInstalled] = useState<string | null>(null);
  return (
    <section aria-labelledby="plugins-heading" className="space-y-4">
      <div>
        <h2 id="plugins-heading" className="text-lg font-semibold">
          Plugins
        </h2>
        <p className="text-sm text-zinc-400">
          Add indexers and notification channels HiveLive doesn't have built in. Each plugin runs on its own, with no access to
          your files, and can only reach the hosts it lists. Plugins start switched off.
        </p>
      </div>

      <div className="flex gap-2 rounded-lg bg-amber-400/10 p-3 text-sm text-amber-200/90">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>Only install plugins you trust. The isolation stops mistakes, but it isn't a guarantee against a plugin written to do harm.</span>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50">
        <div className="space-y-3 border-b border-zinc-800 p-4 text-sm text-zinc-400">
          <div className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1">Install a plugin from its .zip file, or upload a newer version to update it.</span>
            <input
              ref={fileInput}
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // so choosing the same file again still installs it
                if (!file) return;
                setInstalled(null);
                install.mutate(file, { onSuccess: (result) => setInstalled(installedText(result)) });
              }}
            />
            <Button type="button" disabled={install.isPending} onClick={() => fileInput.current?.click()} className="px-3 py-1.5">
              <Upload className="size-4" aria-hidden="true" /> {install.isPending ? "Installing…" : "Install from file"}
            </Button>
          </div>
          <p role="status" className="text-emerald-300 empty:hidden">
            {installed}
          </p>
          {install.error && <FormAlert>{install.error.message}</FormAlert>}
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <FolderOpen className="size-4 shrink-0 text-zinc-500" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              Or copy a plugin's folder into <code className="break-all text-zinc-200">{data?.dir ?? "…"}</code>, then refresh.
            </span>
            <Button type="button" variant="ghost" className="px-3 py-1.5" disabled={isFetching} onClick={() => void refetch()}>
              <RefreshCw className={`size-4 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" /> Refresh
            </Button>
          </div>
        </div>
        {error && (
          <div className="p-4">
            <FormAlert>{error.message}</FormAlert>
          </div>
        )}
        {data && data.plugins.length === 0 && <p className="p-4 text-sm text-zinc-500">No plugins installed.</p>}
        {data && data.plugins.length > 0 && (
          <ul className="divide-y divide-zinc-800">
            {data.plugins.map((p) => (
              <PluginRow key={p.id} plugin={p} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
