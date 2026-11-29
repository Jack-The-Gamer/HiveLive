import { Play, X } from "lucide-react";
import { useEffect, useState } from "react";

const pad = (n: number) => String(n).padStart(2, "0");
const COUNTDOWN_SECS = 10;

/** "Up next in 10 s" after an episode ends (blueprint §5.1 NextEpisodeToast), with Play now / Cancel. */
export function UpNext({
  next,
  onPlay,
  onCancel,
}: {
  next: { seasonNumber: number; episodeNumber: number; title: string | null; quality?: string | null };
  onPlay: () => void;
  onCancel: () => void;
}) {
  const [left, setLeft] = useState(COUNTDOWN_SECS);
  useEffect(() => {
    if (left <= 0) {
      onPlay();
      return;
    }
    const t = window.setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [left, onPlay]);

  return (
    <div role="status" className="w-72 rounded-xl bg-zinc-900/95 p-4 text-sm text-zinc-100 shadow-2xl ring-1 ring-white/10">
      <p className="text-xs font-medium tracking-wide text-zinc-400 uppercase">Up next in {left}s</p>
      <p className="mt-1 font-semibold">
        S{pad(next.seasonNumber)}E{pad(next.episodeNumber)}
        {next.title ? ` · ${next.title}` : ""}
      </p>
      {next.quality && <p className="mt-0.5 text-xs text-zinc-400">{next.quality}</p>}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={onPlay}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-amber-300"
        >
          <Play className="size-3.5 fill-current" aria-hidden="true" /> Play now
        </button>
        <button type="button" onClick={onCancel} className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-zinc-300 hover:bg-white/10">
          <X className="size-3.5" aria-hidden="true" /> Cancel
        </button>
      </div>
    </div>
  );
}
