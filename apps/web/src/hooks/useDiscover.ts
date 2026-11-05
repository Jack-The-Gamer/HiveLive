import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { DiscoverItem, ServerEvent } from "@hivelive/shared";
import { api } from "../lib/api";
import { connectRealtime } from "../lib/realtime";

export function useDiscover() {
  const qc = useQueryClient();

  // "In library" badges and the Recently added row change when downloads finish or get matched.
  useEffect(() => {
    const socket = connectRealtime();
    const refresh = () => void qc.invalidateQueries({ queryKey: ["discover"] });
    const onDownload = (e: Extract<ServerEvent, { type: "download:updated" }>) => {
      if (e.download.status === "COMPLETE") refresh();
    };
    socket.on("library:updated", refresh);
    socket.on("download:updated", onDownload);
    return () => {
      socket.off("library:updated", refresh);
      socket.off("download:updated", onDownload);
    };
  }, [qc]);

  return useQuery({ queryKey: ["discover"], queryFn: api.discover, staleTime: 10 * 60_000 });
}

/** Your personal rows (blueprint §10). They change as you finish things, so refresh after watching. */
export function useRecommended() {
  const qc = useQueryClient();
  useEffect(() => {
    const socket = connectRealtime();
    // Only refetches while Discover is on screen (e.g. you finished something on another device).
    const refresh = () => void qc.invalidateQueries({ queryKey: ["discover", "recommended"] });
    socket.on("watch:updated", refresh);
    return () => {
      socket.off("watch:updated", refresh);
    };
  }, [qc]);
  return useQuery({ queryKey: ["discover", "recommended"], queryFn: api.recommended, staleTime: 5 * 60_000 });
}

const SEARCH_TYPE = { MOVIE: "movie", TV: "tv", ANIME: "anime" } as const;

/** Search page link that looks for downloads of a Discover title. */
export function searchLinkFor(item: DiscoverItem): string {
  return `/search?${new URLSearchParams({ q: item.searchQuery, type: SEARCH_TYPE[item.type] })}`;
}
