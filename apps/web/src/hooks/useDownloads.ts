import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { DownloadClientInput, DownloadClientSettingsView, DownloadView, ServerEvent, TorrentNetworkInput } from "@hivelive/shared";
import { api } from "../lib/api";
import { connectRealtime, disconnectRealtime } from "../lib/realtime";

export const downloadKeys = {
  list: ["downloads"] as const,
  clientStatus: ["downloads", "client-status"] as const,
  clientSettings: ["settings", "download-client"] as const,
  network: ["settings", "download-client", "network"] as const,
};

function upsert(list: DownloadView[] | undefined, d: DownloadView): DownloadView[] | undefined {
  if (!list) return list;
  const rest = list.filter((x) => x.id !== d.id);
  return [d, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function useDownloads() {
  return useQuery({ queryKey: downloadKeys.list, queryFn: api.downloads.list });
}

/** Whether a client is connected, and whether the kill switch has paused torrents (checked every 15s). */
export function useDownloadClientStatus() {
  return useQuery({ queryKey: downloadKeys.clientStatus, queryFn: api.downloads.clientStatus, refetchInterval: 15_000 });
}

/** Keeps the downloads cache live from server events. Mount once, inside the signed-in layout. */
export function useRealtimeSync() {
  const qc = useQueryClient();
  useEffect(() => {
    const socket = connectRealtime();
    const onUpdated = (e: Extract<ServerEvent, { type: "download:updated" }>) =>
      qc.setQueryData<DownloadView[]>(downloadKeys.list, (old) => upsert(old, e.download));
    const onRemoved = (e: Extract<ServerEvent, { type: "download:removed" }>) =>
      qc.setQueryData<DownloadView[]>(downloadKeys.list, (old) => old?.filter((d) => d.id !== e.id));
    // After a reconnect we may have missed events; refetch to catch up.
    const onConnect = () => void qc.invalidateQueries({ queryKey: downloadKeys.list });

    socket.on("download:updated", onUpdated);
    socket.on("download:removed", onRemoved);
    socket.on("connect", onConnect);
    return () => {
      socket.off("download:updated", onUpdated);
      socket.off("download:removed", onRemoved);
      socket.off("connect", onConnect);
      disconnectRealtime();
    };
  }, [qc]);
}

export function useAddDownload() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.downloads.add,
    onSuccess: (d) => qc.setQueryData<DownloadView[]>(downloadKeys.list, (old) => upsert(old, d)),
  });
}

function useJobAction(fn: (id: string) => Promise<DownloadView>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (d) => qc.setQueryData<DownloadView[]>(downloadKeys.list, (old) => upsert(old, d)),
  });
}
export const usePauseDownload = () => useJobAction(api.downloads.pause);
export const useResumeDownload = () => useJobAction(api.downloads.resume);
export const useOrganizeDownload = () => useJobAction(api.downloads.organize);

export function useRemoveDownload() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, deleteFiles }: { id: string; deleteFiles: boolean }) => api.downloads.remove(id, deleteFiles),
    onSuccess: (_v, { id }) =>
      qc.setQueryData<DownloadView[]>(downloadKeys.list, (old) => old?.filter((d) => d.id !== id)),
  });
}

// ---- settings ----

export function useDownloadClientSettings() {
  return useQuery({ queryKey: downloadKeys.clientSettings, queryFn: api.downloadClient.get });
}

export function useSaveDownloadClient() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DownloadClientInput) => api.downloadClient.save(input),
    onSuccess: (data) => {
      qc.setQueryData<DownloadClientSettingsView>(downloadKeys.clientSettings, (old) => old && { ...old, client: data.client });
      void qc.invalidateQueries({ queryKey: downloadKeys.clientStatus });
    },
  });
}

export function useRemoveDownloadClient() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.downloadClient.remove,
    onSuccess: () => {
      qc.setQueryData<DownloadClientSettingsView>(downloadKeys.clientSettings, (old) => old && { ...old, client: null });
      void qc.invalidateQueries({ queryKey: downloadKeys.clientStatus });
    },
  });
}

/** The connection torrent traffic may use (a VPN's), with its live status. */
export function useTorrentNetwork() {
  return useQuery({ queryKey: downloadKeys.network, queryFn: api.downloadClient.network, refetchInterval: 5_000 });
}

export function useSaveTorrentNetwork() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: TorrentNetworkInput) => api.downloadClient.saveNetwork(input),
    onSuccess: (data) => {
      qc.setQueryData(downloadKeys.network, data);
      void qc.invalidateQueries({ queryKey: downloadKeys.clientStatus });
    },
  });
}
