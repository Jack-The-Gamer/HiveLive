import { useQuery } from "@tanstack/react-query";
import { Cpu, Gpu, TriangleAlert } from "lucide-react";
import { api } from "../../lib/api";
import { Badge, FormAlert } from "../ui";

/** Admin, read-only: FFmpeg and the encoder video conversions use (set with HW_ACCEL). */
export function PlaybackSettings() {
  const { data, error } = useQuery({ queryKey: ["settings", "playback"], queryFn: api.playbackSettings });
  const c = data?.conversion ?? null;
  return (
    <section aria-labelledby="playback-heading" className="space-y-4">
      <div>
        <h2 id="playback-heading" className="text-lg font-semibold">
          Playback
        </h2>
        <p className="text-sm text-zinc-400">
          How HiveLive converts files your browser can't play. Hardware encoding is found automatically; set <code>HW_ACCEL</code> to
          choose (<code>none</code>, <code>nvenc</code>, <code>qsv</code>, <code>vaapi</code>, <code>videotoolbox</code>, <code>amf</code>).
        </p>
      </div>
      {error && <FormAlert>{error.message}</FormAlert>}
      {data && (
        <dl className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <dt className="w-32 text-zinc-500">FFmpeg</dt>
            <dd className="text-zinc-200">{data.ffmpeg.available ? data.ffmpeg.version : (data.ffmpeg.problem ?? "Not installed")}</dd>
          </div>
          {c && (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <dt className="w-32 text-zinc-500">Video conversion</dt>
                <dd className="flex items-center gap-2 text-zinc-200">
                  {c.hardware ? <Gpu className="size-4 text-emerald-400" aria-hidden="true" /> : <Cpu className="size-4 text-zinc-400" aria-hidden="true" />}
                  {c.encoder}
                  <Badge tone={c.hardware ? "green" : "neutral"}>{c.hardware ? "Hardware" : "CPU"}</Badge>
                  <span className="text-xs text-zinc-500">HW_ACCEL={c.setting}</span>
                </dd>
              </div>
              {c.problem && (
                <p className="flex gap-2 rounded-lg bg-amber-400/10 p-2.5 text-amber-200/90">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {c.problem}
                </p>
              )}
              {c.tried.length > 0 && (
                <div className="text-xs text-zinc-500">
                  <p>Skipped:</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {c.tried.map((t) => (
                      <li key={t.method}>
                        {t.method}: {t.error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </dl>
      )}
    </section>
  );
}
