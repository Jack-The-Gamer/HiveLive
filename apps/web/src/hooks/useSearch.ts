import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { useSearchParams } from "react-router";
import {
  QUALITIES,
  SEARCH_SORTS,
  SEARCH_TYPES,
  type Quality,
  type SearchSort,
  type SearchType,
} from "@hivelive/shared";
import { api } from "../lib/api";

export interface SearchState {
  q: string;
  type: SearchType;
  quality: Quality[];
  minSeeders: number;
  maxSizeGB: number | undefined;
  sort: SearchSort;
}

const DEFAULTS: SearchState = { q: "", type: "all", quality: [], minSeeders: 0, maxSizeGB: undefined, sort: "seeders" };

const oneOf = <T extends string>(list: readonly T[], v: string | null, fallback: T): T =>
  list.includes(v as T) ? (v as T) : fallback;

function parse(params: URLSearchParams): SearchState {
  return {
    q: params.get("q") ?? "",
    type: oneOf(SEARCH_TYPES, params.get("type"), "all"),
    quality: (params.get("quality") ?? "").split(",").filter((v): v is Quality => QUALITIES.includes(v as Quality)),
    minSeeders: Math.max(0, Number(params.get("minSeeders")) || 0),
    maxSizeGB: Number(params.get("maxSizeGB")) || undefined,
    sort: oneOf(SEARCH_SORTS, params.get("sort"), "seeders"),
  };
}

function serialize(s: SearchState): URLSearchParams {
  const out = new URLSearchParams();
  if (s.q) out.set("q", s.q);
  if (s.type !== DEFAULTS.type) out.set("type", s.type);
  if (s.quality.length) out.set("quality", s.quality.join(","));
  if (s.minSeeders) out.set("minSeeders", String(s.minSeeders));
  if (s.maxSizeGB) out.set("maxSizeGB", String(s.maxSizeGB));
  if (s.sort !== DEFAULTS.sort) out.set("sort", s.sort);
  return out;
}

/** Search query + filters live in the URL, so results are linkable and the back button works. */
export function useSearchState() {
  const [params, setParams] = useSearchParams();
  const state = parse(params);

  // Several filter clicks can land before the URL change re-renders us; build each on the last one.
  const latest = useRef(params);
  latest.current = params;

  function update(patch: Partial<SearchState>) {
    const out = serialize({ ...parse(latest.current), ...patch });
    latest.current = out;
    // A new query gets a history entry; filter tweaks replace the current one.
    setParams(out, { replace: !("q" in patch) });
  }

  const resetFilters = () => update({ quality: [], minSeeders: 0, maxSizeGB: undefined });
  const hasFilters = state.quality.length > 0 || state.minSeeders > 0 || state.maxSizeGB !== undefined;

  return { state, update, resetFilters, hasFilters };
}

export function useSearchResults(state: SearchState) {
  const query = new URLSearchParams({ q: state.q.trim(), type: state.type, sort: state.sort });
  if (state.quality.length) query.set("quality", state.quality.join(","));
  if (state.minSeeders) query.set("minSeeders", String(state.minSeeders));
  if (state.maxSizeGB) query.set("maxSizeGB", String(state.maxSizeGB));

  return useQuery({
    queryKey: ["search", query.toString()],
    queryFn: () => api.search(query),
    enabled: state.q.trim().length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
}
