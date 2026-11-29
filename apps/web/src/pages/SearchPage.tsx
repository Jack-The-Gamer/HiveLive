import { groupSearchResults } from "@hivelive/shared";
import { Search } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { IndexerStatusBar } from "../components/search/IndexerStatusBar";
import { ResultsList } from "../components/search/ResultsList";
import { SearchFilters } from "../components/search/SearchFilters";
import { Button, FormAlert } from "../components/ui";
import { useCurrentUser } from "../hooks/useAuth";
import { useSearchResults, useSearchState } from "../hooks/useSearch";
import { usePageTitle } from "../hooks/usePageTitle";

function ResultCount({ results, titles }: { results: number; titles: number }) {
  const titleLabel = `${titles} title${titles === 1 ? "" : "s"}`;
  if (results === titles) return titleLabel;
  return `${titleLabel} · ${results} versions`;
}

function Notice({ children }: { children: ReactNode }) {
  // A status message: screen readers announce it when it changes.
  return (
    <div role="status" className="rounded-xl border border-dashed border-zinc-800 p-8 text-center text-zinc-400">
      {children}
    </div>
  );
}

export function SearchPage() {
  usePageTitle("Search");
  const { state, update, resetFilters, hasFilters } = useSearchState();
  const { data, error, isFetching } = useSearchResults(state);
  const { data: user } = useCurrentUser();
  const [input, setInput] = useState(state.q);

  // Keep the box in sync when the URL changes (back/forward).
  useEffect(() => setInput(state.q), [state.q]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (input.trim()) update({ q: input.trim() });
  }

  const tooShort = state.q.trim().length > 0 && state.q.trim().length < 2;

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Search</h1>

      <form onSubmit={onSubmit} role="search" className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
          <input
            type="search"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Search movies, shows, anime…"
            aria-label="Search all indexers"
            autoFocus
            className="w-full rounded-xl border border-zinc-700 bg-zinc-900 py-3 pr-3 pl-10 text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:ring-1 focus:ring-amber-400 focus:outline-none"
          />
        </div>
        <Button type="submit" className="rounded-xl px-5">
          Search
        </Button>
      </form>

      <SearchFilters state={state} update={update} />

      {/* Only the status lines are live regions (not the whole table, which would be read out in full). */}
      <div className="space-y-4">
        {!state.q && <Notice>Search once across every indexer you've connected.</Notice>}
        {tooShort && <Notice>Type at least 2 characters.</Notice>}
        {error && <FormAlert>{error.message}</FormAlert>}
        {isFetching && !data && <Notice>Searching your indexers…</Notice>}

        {data && state.q && (
          <>
            {data.indexers.length === 0 ? (
              <Notice>
                No indexers are connected yet.{" "}
                {user?.role === "ADMIN" ? (
                  <Link to="/settings" className="font-medium text-amber-300 hover:underline">
                    Add one in Settings
                  </Link>
                ) : (
                  "Ask your admin to add one."
                )}
              </Notice>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <IndexerStatusBar indexers={data.indexers} cached={data.cached} />
                  <p role="status" className={`text-sm text-zinc-400 ${isFetching ? "opacity-50" : ""}`}>
                    <ResultCount results={data.results.length} titles={groupSearchResults(data.results, state.sort).length} />
                    {data.totalBeforeFilters > data.results.length &&
                      ` · ${data.totalBeforeFilters - data.results.length} hidden by filters`}
                  </p>
                </div>

                {data.results.length > 0 ? (
                  <div className={isFetching ? "opacity-60 transition-opacity" : ""}>
                    <ResultsList results={data.results} sort={state.sort} />
                  </div>
                ) : data.totalBeforeFilters > 0 && hasFilters ? (
                  <Notice>
                    Every result is hidden by your filters.{" "}
                    <button type="button" onClick={resetFilters} className="font-medium text-amber-300 hover:underline">
                      Clear filters
                    </button>
                  </Notice>
                ) : data.indexers.every((i) => !i.ok) ? (
                  <Notice>None of your indexers responded. Check them in Settings.</Notice>
                ) : (
                  <Notice>Nothing found for “{state.q}”.</Notice>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
