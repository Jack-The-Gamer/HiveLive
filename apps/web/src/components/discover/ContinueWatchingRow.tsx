import { Film, Play } from "lucide-react";
import { Link } from "react-router";
import type { ContinueWatchingEntry } from "@hivelive/shared";
import { useContinueWatching } from "../../hooks/useWatch";

const pad = (n: number) => String(n).padStart(2, "0");

function subtitle(e: ContinueWatchingEntry): string {
  const ep = e.episode ? `S${pad(e.episode.seasonNumber)}E${pad(e.episode.episodeNumber)}` : null;
  if (e.kind === "next") return `Next: ${ep}${e.episode?.title ? ` · ${e.episode.title}` : ""}`;
  const left = e.durationSecs ? Math.max(1, Math.round((e.durationSecs - e.positionSecs) / 60)) : null;
  return [ep, left ? `${left} min left` : null].filter(Boolean).join(" · ");
}

/** Movies part-way through and the next episode of shows you're watching (blueprint §7, Phase 4). */
export function ContinueWatchingRow() {
  const { data } = useContinueWatching();
  if (!data?.length) return null;

  return (
    <section aria-label="Continue watching" className="space-y-3">
      <h2 className="text-lg font-semibold">Continue watching</h2>
      <ul className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:thin] md:-mx-0 md:scroll-px-0 md:px-0">
        {data.map((e) => {
          const image = e.episode?.stillUrl ?? e.item.backdropUrl;
          const fraction = e.kind === "resume" && e.durationSecs ? Math.min(1, e.positionSecs / e.durationSecs) : 0;
          return (
            <li key={e.item.id} className="w-60 shrink-0 snap-start sm:w-72">
              <Link to={`/watch/${e.fileId}`} className="group block focus-visible:outline-none">
                <div className="relative aspect-video overflow-hidden rounded-xl bg-zinc-800 ring-amber-400 group-focus-visible:ring-2">
                  {image ? (
                    <img src={image} alt="" loading="lazy" className="h-full w-full object-cover transition group-hover:brightness-110" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-zinc-600">
                      <Film className="size-8" aria-hidden="true" />
                    </div>
                  )}
                  <span className="absolute inset-0 flex items-center justify-center opacity-0 transition group-hover:opacity-100">
                    <span className="rounded-full bg-black/60 p-3 text-white">
                      <Play className="size-5 fill-current" aria-hidden="true" />
                    </span>
                  </span>
                  {fraction > 0 && (
                    <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
                      <div className="h-full bg-amber-400" style={{ width: `${fraction * 100}%` }} />
                    </div>
                  )}
                </div>
                <p className="mt-2 truncate text-sm font-medium">
                  <span className="sr-only">Play </span>
                  {e.item.title}
                </p>
                <p className="truncate text-xs text-zinc-500">{subtitle(e) || (e.item.year ?? "")}</p>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
