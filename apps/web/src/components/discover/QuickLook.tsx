import { Star, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { MEDIA_TYPE_LABELS, type DiscoverItem } from "@hivelive/shared";
import { Poster } from "../library/Poster";
import { Badge } from "../ui";
import { ItemActions } from "./ItemActions";

/** A quick look at a Discover title without leaving the page. */
export function QuickLook({ item, onClose }: { item: DiscoverItem | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (item && !dialog.open) dialog.showModal();
    if (!item && dialog.open) dialog.close();
  }, [item]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()} // click on the backdrop closes
      aria-labelledby="quicklook-title"
      className="m-auto w-[min(40rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 p-0 text-zinc-100 shadow-2xl backdrop:bg-black/70"
    >
      {item && (
        <>
          <div className="relative h-40 bg-zinc-900 sm:h-52">
            {item.backdropUrl && <img src={item.backdropUrl} alt="" className="h-full w-full object-cover opacity-70" />}
            <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 to-transparent" />
            <button
              type="button"
              onClick={onClose}
              className="absolute top-3 right-3 rounded-full bg-black/50 p-1.5 text-zinc-200 hover:bg-black/70"
              aria-label="Close"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="-mt-16 flex gap-4 p-5 pt-0">
            <Poster title={item.title} year={item.year} posterUrl={item.posterUrl} className="relative w-24 shrink-0 shadow-xl sm:w-28" />
            <div className="min-w-0 space-y-2 pt-16">
              <h2 id="quicklook-title" className="text-lg leading-tight font-semibold">
                {item.title}
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
                <Badge tone="amber">{MEDIA_TYPE_LABELS[item.type]}</Badge>
                {item.year && <span>{item.year}</span>}
                {item.rating !== null && (
                  <span className="inline-flex items-center gap-1 text-zinc-300">
                    <Star className="size-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                    {item.rating.toFixed(1)}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="space-y-4 px-5 pb-5">
            <p className="max-h-48 overflow-y-auto text-sm leading-relaxed whitespace-pre-line text-zinc-300">
              {item.overview ?? "No description available."}
            </p>
            <ItemActions item={item} />
          </div>
        </>
      )}
    </dialog>
  );
}
