import { QUALITIES, type Quality, type SearchSort, type SearchType } from "@hivelive/shared";
import type { SearchState } from "../../hooks/useSearch";

const TYPES: Array<[SearchType, string]> = [
  ["all", "All"],
  ["movie", "Movies"],
  ["tv", "TV"],
  ["anime", "Anime"],
];
const SORTS: Array<[SearchSort, string]> = [
  ["seeders", "Most seeders"],
  ["relevance", "Best match"],
  ["age", "Newest"],
  ["size", "Largest"],
];
const SEEDERS = [0, 1, 5, 20, 100];
const SIZES = [2, 5, 10, 25, 50];

const pill = (active: boolean) =>
  `rounded-full px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-amber-400 ${
    active ? "bg-amber-400 text-zinc-950" : "bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700"
  }`;

const selectClass =
  "rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-200 focus:border-amber-400 focus:outline-none";

export function SearchFilters({
  state,
  update,
}: {
  state: SearchState;
  update: (patch: Partial<SearchState>) => void;
}) {
  const toggleQuality = (q: Quality) =>
    update({ quality: state.quality.includes(q) ? state.quality.filter((x) => x !== q) : [...state.quality, q] });

  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-6">
      <div role="group" aria-label="Type" className="flex flex-wrap gap-1.5">
        {TYPES.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={state.type === value} className={pill(state.type === value)} onClick={() => update({ type: value })}>
            {label}
          </button>
        ))}
      </div>

      <div role="group" aria-label="Quality" className="flex flex-wrap gap-1.5">
        {QUALITIES.map((q) => {
          const active = state.quality.includes(q);
          return (
            <button key={q} type="button" aria-pressed={active} className={pill(active)} onClick={() => toggleQuality(q)}>
              {q === "2160p" ? "4K" : q}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
        <label className="flex items-center gap-2">
          Seeders
          <select className={selectClass} value={state.minSeeders} onChange={(e) => update({ minSeeders: Number(e.target.value) })}>
            {SEEDERS.map((n) => (
              <option key={n} value={n}>
                {n === 0 ? "Any" : `${n}+`}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          Size
          <select
            className={selectClass}
            value={state.maxSizeGB ?? 0}
            onChange={(e) => update({ maxSizeGB: Number(e.target.value) || undefined })}
          >
            <option value={0}>Any</option>
            {SIZES.map((n) => (
              <option key={n} value={n}>
                Under {n} GB
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          Sort
          <select className={selectClass} value={state.sort} onChange={(e) => update({ sort: e.target.value as SearchSort })}>
            {SORTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
