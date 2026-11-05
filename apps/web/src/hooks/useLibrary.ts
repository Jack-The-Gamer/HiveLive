import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { LibrarySort, MediaType, ServerEvent } from "@hivelive/shared";
import { api } from "../lib/api";
import { connectRealtime } from "../lib/realtime";

export interface LibraryFilters {
  type?: MediaType;
  q?: string;
  sort: LibrarySort;
}

export function useLibrary(filters: LibraryFilters) {
  const query = new URLSearchParams({ sort: filters.sort });
  if (filters.type) query.set("type", filters.type);
  if (filters.q?.trim()) query.set("q", filters.q.trim());
  return useQuery({
    queryKey: ["library", "list", query.toString()],
    queryFn: () => api.library.list(query),
    placeholderData: keepPreviousData,
  });
}

export function useLibraryItem(id: string) {
  return useQuery({ queryKey: ["library", "item", id], queryFn: () => api.library.detail(id) });
}

export function usePlayback(fileId: string) {
  return useQuery({ queryKey: ["library", "playback", fileId], queryFn: () => api.library.playback(fileId), retry: false });
}

export function useRemoveLibraryItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, deleteFiles }: { id: string; deleteFiles: boolean }) => api.library.remove(id, deleteFiles),
    // Drop the deleted title's cache instead of refetching it (it would just 404), and don't wait on the list.
    onSuccess: (_v, { id }) => {
      qc.removeQueries({ queryKey: ["library", "item", id] });
      void qc.invalidateQueries({ queryKey: ["library", "list"] });
    },
  });
}

/** Refresh library views when a download finishes organizing. */
export function useLibraryRealtime() {
  const qc = useQueryClient();
  useEffect(() => {
    const socket = connectRealtime();
    const onUpdated = (e: Extract<ServerEvent, { type: "download:updated" }>) => {
      if (e.download.status === "COMPLETE") void qc.invalidateQueries({ queryKey: ["library"] });
    };
    socket.on("download:updated", onUpdated);
    return () => void socket.off("download:updated", onUpdated);
  }, [qc]);
}
