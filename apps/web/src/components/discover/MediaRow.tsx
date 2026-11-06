import { Check, ChevronLeft, ChevronRight, Star } from "lucide-react";
import { useRef } from "react";
import type { DiscoverItem } from "@hivelive/shared";
import { Poster } from "../library/Poster";

/** A horizontally scrolling row of poster cards (blueprint §16). */
export function MediaRow({
  title,
  items,
  onSelect,
}: {
  title: string;
  items: DiscoverItem[];
  onSelect: (item: DiscoverItem) => void;
}) {
  const scroller = useRef<HTMLUListElement>(null);
  const scroll = (dir: 1 | -1) => {
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.current?.scrollBy({ left: dir * scroller.current.clientWidth * 0.8, behavior: smooth ? "smooth" : "auto" });
  };

  return (
    <section aria-label={title} className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="hidden gap-1 md:flex">
          <button type="button" onClick={() => scroll(-1)} className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800" aria-label={`Scroll ${title} left`}>
            <ChevronLeft className="size-4" />
          </button>
          <button type="button" onClick={() => scroll(1)} className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800" aria-label={`Scroll ${title} right`}>
            <ChevronRight className="size-4" />
          </button>
        </div>
      </div>
      {/* scroll-px keeps snapped cards off the screen edge on phones (snapping ignores plain padding). */}
      <ul
        ref={scroller}
        className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:thin] md:-mx-0 md:scroll-px-0 md:px-0"
      >
        {items.map((item) => (
          <li key={item.key} className="w-32 shrink-0 snap-start sm:w-36">
            <button type="button" onClick={() => onSelect(item)} className="group block w-full text-left focus-visible:outline-none">
              <div className="relative">
                <Poster
                  title={item.title}
                  year={item.year}
                  posterUrl={item.posterUrl}
                  className="w-full ring-amber-400 transition group-hover:brightness-110 group-focus-visible:ring-2"
                />
                {item.libraryItemId && item.provider !== "library" && (
                  <span
                    className="absolute top-2 right-2 rounded-full bg-emerald-500 p-1 text-zinc-950"
                    title="In your library"
                    aria-label="In your library"
                  >
                    <Check className="size-3" />
                  </span>
                )}
              </div>
              <p className="mt-2 truncate text-sm font-medium">{item.title}</p>
              <p className="flex items-center gap-2 text-xs text-zinc-500">
                {item.year && <span>{item.year}</span>}
                {item.rating !== null && (
                  <span className="inline-flex items-center gap-0.5">
                    <Star className="size-3 fill-amber-400/80 text-amber-400/80" aria-hidden="true" />
                    {item.rating.toFixed(1)}
                  </span>
                )}
              </p>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
