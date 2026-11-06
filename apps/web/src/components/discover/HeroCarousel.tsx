import { ChevronLeft, ChevronRight, Pause, Play, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { MEDIA_TYPE_LABELS, type DiscoverItem } from "@hivelive/shared";
import { ItemActions } from "./ItemActions";

const ROTATE_MS = 8000;

/** Rotating trending titles with big backdrops (blueprint §16). Pauses on hover/focus and for reduced motion. */
export function HeroCarousel({ items, onMoreInfo }: { items: DiscoverItem[]; onMoreInfo: (item: DiscoverItem) => void }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  /** Stopped with the pause button (WCAG 2.2.2), as opposed to paused while the pointer or focus is on it. */
  const [stopped, setStopped] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const count = items.length;

  useEffect(() => {
    if (paused || stopped || count < 2) return;
    const t = setInterval(() => setIndex((i) => (i + 1) % count), ROTATE_MS);
    return () => clearInterval(t);
  }, [paused, stopped, count]);

  if (count === 0) return null;
  const item = items[index % count]!;
  const go = (delta: number) => setIndex((i) => (i + delta + count) % count);

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Trending now"
      className="relative -mx-4 -mt-6 overflow-hidden md:-mx-10 md:-mt-10"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="relative aspect-[4/3] w-full sm:aspect-[16/7] lg:aspect-[21/8]">
        {items.map((x, i) => (
          <img
            key={x.key}
            src={x.backdropUrl ?? undefined}
            alt=""
            aria-hidden={i !== index}
            className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-700 ${i === index ? "opacity-100" : "opacity-0"}`}
          />
        ))}
        <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/50 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-zinc-950/80 via-zinc-950/20 to-transparent" />

        <div className="absolute inset-x-0 bottom-0 space-y-3 px-4 pb-6 md:px-10 md:pb-10" aria-live={paused ? "polite" : "off"}>
          <p className="text-xs font-semibold tracking-widest text-amber-300 uppercase">
            Trending {MEDIA_TYPE_LABELS[item.type] === "Movie" ? "movie" : MEDIA_TYPE_LABELS[item.type]}
          </p>
          <h2 className="max-w-2xl text-2xl font-bold tracking-tight md:text-4xl">{item.title}</h2>
          <div className="flex items-center gap-3 text-sm text-zinc-300">
            {item.year && <span>{item.year}</span>}
            {item.rating !== null && (
              <span className="inline-flex items-center gap-1">
                <Star className="size-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                {item.rating.toFixed(1)}
              </span>
            )}
          </div>
          {item.overview && <p className="line-clamp-2 max-w-xl text-sm text-zinc-300 md:line-clamp-3">{item.overview}</p>}
          <ItemActions item={item} onMoreInfo={() => onMoreInfo(item)} />
        </div>

        {count > 1 && (
          <>
            <button
              type="button"
              onClick={() => go(-1)}
              className="absolute top-1/2 left-2 hidden -translate-y-1/2 rounded-full bg-black/40 p-2 text-white hover:bg-black/60 md:block"
              aria-label="Previous"
            >
              <ChevronLeft className="size-5" />
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              className="absolute top-1/2 right-2 hidden -translate-y-1/2 rounded-full bg-black/40 p-2 text-white hover:bg-black/60 md:block"
              aria-label="Next"
            >
              <ChevronRight className="size-5" />
            </button>
            <div className="absolute right-2 bottom-2 flex items-center md:right-8 md:bottom-8">
              <button
                type="button"
                onClick={() => setStopped((s) => !s)}
                className="mr-1 rounded-full p-1.5 text-white/80 hover:bg-black/40 hover:text-white"
                aria-label={stopped ? "Play slideshow" : "Pause slideshow"}
              >
                {stopped ? <Play className="size-3.5 fill-current" /> : <Pause className="size-3.5 fill-current" />}
              </button>
              {/* A small dot inside a 24 px button, so it's easy to hit. */}
              {items.map((x, i) => (
                <button
                  key={x.key}
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-label={`Show ${x.title}`}
                  aria-current={i === index}
                  className="group rounded-full p-[9px]"
                >
                  <span
                    className={`block h-1.5 rounded-full transition-all ${i === index ? "w-6 bg-amber-400" : "w-1.5 bg-white/40 group-hover:bg-white/70"}`}
                  />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
