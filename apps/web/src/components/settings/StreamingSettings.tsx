import { TriangleAlert } from "lucide-react";
import { usePreviewSettings, useSavePreviewSettings } from "../../hooks/usePreview";
import { FormAlert, Switch } from "../ui";

/** Admin switch for preview streaming (watching search results while they download). */
export function StreamingSettings() {
  const { data } = usePreviewSettings();
  const save = useSavePreviewSettings();
  const enabled = data?.enabled ?? false;

  return (
    <section aria-labelledby="streaming-heading" className="space-y-4">
      <div>
        <h2 id="streaming-heading" className="text-lg font-semibold">
          Streaming
        </h2>
        <p className="text-sm text-zinc-400">
          Lets everyone watch a search result straight away, while it downloads, with <strong className="font-medium text-zinc-300">Stream</strong>.
          Nothing is kept: the partial download is deleted when you stop watching, unless you choose Add to library.
        </p>
      </div>

      <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="font-medium">Stream while downloading</p>
            <p className="text-sm text-zinc-400">{enabled ? "On" : "Off"}</p>
          </div>
          <Switch
            checked={enabled}
            onChange={(on) => save.mutate(on)}
            disabled={!data || save.isPending}
            label="Stream while downloading"
          />
        </div>
        <p className="flex gap-2 rounded-lg bg-amber-400/10 p-3 text-sm text-amber-200/90">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            Streaming connects to peers from HiveLive's own server. If you use qBittorrent or Transmission behind a VPN, streaming doesn't go
            through it: peers will see this server's own IP address.
          </span>
        </p>
        {save.error && <FormAlert>{save.error.message}</FormAlert>}
      </div>
    </section>
  );
}
