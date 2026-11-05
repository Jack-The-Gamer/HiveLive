import { Search } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { LIBRARY_SORTS, MEDIA_TYPES, MEDIA_TYPE_LABELS, type LibrarySort, type MediaType } from "@hivelive/shared";
import { Poster } from "../components/library/Poster";
import { Badge, FormAlert } from "../components/ui";
import { useLibrary, useLibraryRealtime } from "../hooks/useLibrary";

const SORT_LABELS: Record<LibrarySort, string> = { added: "Recently added", title: "Title", year: "Release year" };

const pill = (active: boolean) =>
  `rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
    active ? "bg-amber-400 text-zinc-950" : "bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700"
  }`;

export function LibraryPage() {
  useLibraryRealtime();
  const [params, setParams] = useSearchParams();
  const type = MEDIA_TYPES.find((t) => t === params.get("type"));
  const sort = LIBRARY_SORTS.find((s) => s === params.get("sort")) ?? "added";
  const [q, setQ] = useState("");
  const { data: items, isPending, error } = useLibrary({ type, sort, q });

  const set = (key: string, value: string | undefined) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Library</h1>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div role="group" aria-label="Type" className="flex flex-wrap gap-1.5">
          <button type="button" aria-pressed={!type} className={pill(!type)} onClick={() => set("type", undefined)}>
            All
          </button>
          {MEDIA_TYPES.map((t: MediaType) => (
            <button key={t} type="button" aria-pressed={type === t} className={pill(type === t)} onClick={() => set("type", t)}>
              {t === "MOVIE" ? "Movies" : MEDIA_TYPE_LABELS[t]}
            </button>
          ))}
        </div>
        <div className="relative sm:ml-auto sm:w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter titles"
            aria-label="Filter library titles"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 py-1.5 pr-2 pl-8 text-sm focus:border-amber-400 focus:outline-none"
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-zinc-400">
          Sort
          <select
            value={sort}
            onChange={(e) => set("sort", e.target.value === "added" ? undefined : e.target.value)}
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-200 focus:border-amber-400 focus:outline-none"
          >
            {LIBRARY_SORTS.map((s) => (
              <option key={s} value={s}>
                {SORT_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && <FormAlert>{error.message}</FormAlert>}
      {isPending && <p className="text-sm text-zinc-500">Loading…</p>}

      {items?.length === 0 && (
        <div className="rounded-xl border border-dashed border-zinc-800 p-10 text-center text-zinc-400">
          {type || q ? (
            "Nothing matches."
          ) : (
            <>
              Your library is empty. Finished downloads appear here automatically.{" "}
              <Link to="/search" className="font-medium text-amber-300 hover:underline">
                Find something in Search
              </Link>
            </>
          )}
        </div>
      )}

      {items && items.length > 0 && (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {items.map((item) => (
            <li key={item.id}>
              <Link to={`/library/${item.id}`} className="group block focus-visible:outline-none">
                <div className="relative">
                  <Poster
                    title={item.title}
                    year={item.year}
                    posterUrl={item.posterUrl}
                    className="w-full ring-amber-400 transition group-hover:brightness-110 group-focus-visible:ring-2"
                  />
                  {item.matchStatus === "NEEDS_REVIEW" && (
                    <span className="absolute top-2 left-2 rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-semibold text-zinc-950">
                      Check match
                    </span>
                  )}
                </div>
                <p className="mt-2 truncate text-sm font-medium">{item.title}</p>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-500">
                  {item.year && <span>{item.year}</span>}
                  {item.type !== "MOVIE" && (
                    <span>
                      {item.episodeCount} ep{item.episodeCount === 1 ? "" : "s"}
                    </span>
                  )}
                  {item.resolutions[0] && <Badge>{item.resolutions[0] === "2160p" ? "4K" : item.resolutions[0]}</Badge>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
