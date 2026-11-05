import type { IndexerSearchStatus } from "@hivelive/shared";

/** One chip per indexer: how many results it returned, or why it failed. */
export function IndexerStatusBar({ indexers, cached }: { indexers: IndexerSearchStatus[]; cached: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {indexers.map((i) => (
        <span
          key={i.indexerId}
          title={i.error ?? `${i.resultCount} results in ${i.latencyMs} ms`}
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 ${
            i.ok ? "bg-zinc-800/80 text-zinc-300" : "bg-red-500/10 text-red-300"
          }`}
        >
          <span className={`size-1.5 rounded-full ${i.ok ? "bg-emerald-500" : "bg-red-500"}`} aria-hidden="true" />
          {i.name}
          <span className="text-zinc-500">{i.ok ? i.resultCount : "failed"}</span>
        </span>
      ))}
      {cached && <span className="text-zinc-500">· cached results</span>}
    </div>
  );
}
