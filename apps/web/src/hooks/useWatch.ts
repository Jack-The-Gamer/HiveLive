import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { ServerEvent } from "@hivelive/shared";
import { api } from "../lib/api";
import { connectRealtime } from "../lib/realtime";

export const watchKeys = { continueWatching: ["watch", "continue"] as const };

/** Views that show watch state. (Not the player's own data: refetching that mid-movie would be pointless.) */
function refreshWatchViews(qc: QueryClient, libraryItemId?: string) {
  void qc.invalidateQueries({ queryKey: ["library", "list"] });
  void qc.invalidateQueries({ queryKey: watchKeys.continueWatching });
  if (libraryItemId) void qc.invalidateQueries({ queryKey: ["library", "item", libraryItemId] });
  else void qc.invalidateQueries({ queryKey: ["library", "item"] });
}

export function useContinueWatching() {
  return useQuery({ queryKey: watchKeys.continueWatching, queryFn: api.watch.continueWatching });
}

/** Keeps watch state current when you watch on another tab or device (blueprint §15). Mount once. */
export function useWatchRealtime() {
  const qc = useQueryClient();
  useEffect(() => {
    const socket = connectRealtime();
    const onWatch = (e: Extract<ServerEvent, { type: "watch:updated" }>) => refreshWatchViews(qc, e.libraryItemId);
    socket.on("watch:updated", onWatch);
    return () => {
      socket.off("watch:updated", onWatch);
    };
  }, [qc]);
}

type WatchTarget =
  | { kind: "item"; id: string }
  | { kind: "season"; id: string; season: number }
  | { kind: "episode"; id: string };

/** Mark watched/unwatched and favorite, for one title (its page refreshes afterwards). */
export function useWatchActions(libraryItemId: string) {
  const qc = useQueryClient();
  const done = () => refreshWatchViews(qc, libraryItemId);
  return {
    setWatched: useMutation({
      mutationFn: ({ target, watched }: { target: WatchTarget; watched: boolean }) =>
        target.kind === "item"
          ? api.watch.setItemWatched(target.id, watched)
          : target.kind === "season"
            ? api.watch.setSeasonWatched(target.id, target.season, watched)
            : api.watch.setEpisodeWatched(target.id, watched),
      onSuccess: done,
    }),
    setFavorite: useMutation({ mutationFn: (favorite: boolean) => api.watch.setFavorite(libraryItemId, favorite), onSuccess: done }),
  };
}
