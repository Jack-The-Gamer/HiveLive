import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { LibrarySort, MediaType, MetadataProvider, ServerEvent, WatchStatus } from "@hivelive/shared";
import { api } from "../lib/api";
import { detectCaps } from "../lib/capabilities";
import { connectRealtime } from "../lib/realtime";

export interface LibraryFilters {
  type?: MediaType;
  q?: string;
  sort: LibrarySort;
  status?: WatchStatus;
  favorites?: boolean;
}

export function useLibrary(filters: LibraryFilters) {
  const query = new URLSearchParams({ sort: filters.sort });
  if (filters.type) query.set("type", filters.type);
  if (filters.q?.trim()) query.set("q", filters.q.trim());
  if (filters.status) query.set("status", filters.status);
  if (filters.favorites) query.set("favorites", "true");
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
  return useQuery({
    queryKey: ["library", "playback", fileId],
    queryFn: () => api.library.playback(fileId, detectCaps()),
    retry: false,
    // The decision depends on this browser; don't refetch mid-movie. Not kept after leaving the player,
    // so coming back picks up where you left off.
    staleTime: Infinity,
    gcTime: 0,
  });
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

export function useMatchCandidates(id: string, query: { q?: string; year?: number }, enabled: boolean) {
  return useQuery({
    queryKey: ["library", "match", id, query.q ?? "", query.year ?? null],
    queryFn: () => api.library.matchCandidates(id, query),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useApplyMatch(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ provider, externalId }: { provider: MetadataProvider; externalId: string }) =>
      api.library.applyMatch(id, provider, externalId),
    onSuccess: (detail) => {
      qc.setQueryData(["library", "item", id], detail);
      void qc.invalidateQueries({ queryKey: ["library", "list"] });
    },
  });
}

export function useRefreshMetadata(id: string) {
  return useMutation({ mutationFn: () => api.library.refreshMetadata(id) });
}

/** Refresh library views when downloads finish organizing or metadata lookups complete. */
export function useLibraryRealtime() {
  const qc = useQueryClient();
  useEffect(() => {
    const socket = connectRealtime();
    const onDownload = (e: Extract<ServerEvent, { type: "download:updated" }>) => {
      if (e.download.status === "COMPLETE") void qc.invalidateQueries({ queryKey: ["library", "list"] });
    };
    const onLibrary = (e: Extract<ServerEvent, { type: "library:updated" }>) => {
      void qc.invalidateQueries({ queryKey: ["library", "list"] });
      void qc.invalidateQueries({ queryKey: ["library", "item", e.libraryItemId] });
    };
    socket.on("download:updated", onDownload);
    socket.on("library:updated", onLibrary);
    return () => {
      socket.off("download:updated", onDownload);
      socket.off("library:updated", onLibrary);
    };
  }, [qc]);
}

// ---- settings ----

export function useMetadataSettings() {
  return useQuery({ queryKey: ["settings", "metadata"], queryFn: api.metadataSettings.get });
}

export function useSaveTmdbKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (key: string) => api.metadataSettings.save(key),
    onSuccess: (data) => qc.setQueryData(["settings", "metadata"], { tmdb: data.tmdb, anilist: data.anilist }),
  });
}

export function useRemoveTmdbKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.metadataSettings.remove,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings", "metadata"] }),
  });
}
