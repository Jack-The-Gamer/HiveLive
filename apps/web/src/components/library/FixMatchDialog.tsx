import { Search, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LibraryItemDetail } from "@hivelive/shared";
import { useApplyMatch, useMatchCandidates } from "../../hooks/useLibrary";
import { Badge, Button, FormAlert } from "../ui";
import { Poster } from "./Poster";

/**
 * "Which title is this?" picker (blueprint §9 disambiguation). Lists provider matches for the item's
 * title/year, or a custom search, and applies the one the admin picks.
 */
export function FixMatchDialog({ item, open, onClose }: { item: LibraryItemDetail; open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState<{ q?: string; year?: number }>({});
  const candidates = useMatchCandidates(item.id, query, open);
  const apply = useApplyMatch(item.id);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  function onSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const q = String(f.get("q") ?? "").trim();
    const year = Number(f.get("year")) || undefined;
    setQuery(q ? { q, year } : {});
  }

  const source = item.type === "ANIME" ? "AniList" : "TMDB";

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="fix-match-title"
      className="m-auto w-[min(42rem,calc(100vw-2rem))] rounded-2xl border border-zinc-800 bg-zinc-950 p-0 text-zinc-100 shadow-2xl backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between border-b border-zinc-800 p-4">
        <h2 id="fix-match-title" className="font-semibold">
          Which title is this?
        </h2>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800" aria-label="Close">
          <X className="size-4" />
        </button>
      </div>

      <div className="space-y-4 p-4">
        <form onSubmit={onSearch} className="flex gap-2">
          <input
            name="q"
            defaultValue={item.title}
            aria-label={`Search ${source}`}
            className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm focus:border-amber-400 focus:outline-none"
          />
          <input
            name="year"
            type="number"
            inputMode="numeric"
            placeholder="Year"
            defaultValue={item.year ?? ""}
            aria-label="Year (optional)"
            className="w-24 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm focus:border-amber-400 focus:outline-none"
          />
          <Button type="submit" variant="secondary" className="px-3 py-2">
            <Search className="size-4" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Search</span>
          </Button>
        </form>

        {candidates.error && <FormAlert>{candidates.error.message}</FormAlert>}
        {apply.error && <FormAlert>{apply.error.message}</FormAlert>}
        {candidates.isFetching && <p className="text-sm text-zinc-500">Searching {source}…</p>}
        {candidates.data?.length === 0 && <p className="text-sm text-zinc-400">No matches on {source}. Try a different title.</p>}

        <ul className="max-h-[55vh] space-y-2 overflow-y-auto">
          {candidates.data?.map((c) => (
            <li key={`${c.provider}:${c.externalId}`} className="flex gap-3 rounded-xl border border-zinc-800 p-3">
              <Poster title={c.title} year={c.year} posterUrl={c.posterUrl} className="w-14 shrink-0 self-start !rounded-md" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {c.title} {c.year && <span className="font-normal text-zinc-500">({c.year})</span>}
                </p>
                {c.originalTitle && c.originalTitle !== c.title && (
                  <p className="text-xs text-zinc-500">{c.originalTitle}</p>
                )}
                {c.overview && <p className="mt-1 line-clamp-2 text-xs text-zinc-400">{c.overview}</p>}
                <div className="mt-1.5 flex items-center gap-2">
                  <Badge>{c.provider === "tmdb" ? "TMDB" : "AniList"}</Badge>
                  <span className="text-xs text-zinc-500">{Math.round(c.score * 100)}% match</span>
                </div>
              </div>
              <Button
                className="self-center px-3 py-1.5"
                disabled={apply.isPending}
                onClick={() => apply.mutate({ provider: c.provider, externalId: c.externalId }, { onSuccess: onClose })}
              >
                Use this
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
