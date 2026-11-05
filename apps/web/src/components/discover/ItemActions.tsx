import { Check, Download, Info } from "lucide-react";
import { Link } from "react-router";
import type { DiscoverItem } from "@hivelive/shared";
import { searchLinkFor } from "../../hooks/useDiscover";

const primary =
  "inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-sm font-semibold text-zinc-950 hover:bg-amber-300";
const secondary =
  "inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3.5 py-2 text-sm font-semibold text-zinc-100 backdrop-blur hover:bg-white/20";

/** "Open in library" for titles we have, otherwise "Find downloads" (runs a Search for it). */
export function ItemActions({ item, onMoreInfo }: { item: DiscoverItem; onMoreInfo?: () => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {item.libraryItemId ? (
        <Link to={`/library/${item.libraryItemId}`} className={primary}>
          <Check className="size-4" aria-hidden="true" /> In your library
        </Link>
      ) : (
        <Link to={searchLinkFor(item)} className={primary}>
          <Download className="size-4" aria-hidden="true" /> Find downloads
        </Link>
      )}
      {onMoreInfo && (
        <button type="button" onClick={onMoreInfo} className={secondary}>
          <Info className="size-4" aria-hidden="true" /> More info
        </button>
      )}
    </div>
  );
}
