import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { P2pSettingsUpdate } from "@hivelive/shared";
import { api } from "../lib/api";

const key = ["settings", "p2p-index"] as const;

export function useP2pSettings() {
  return useQuery({ queryKey: key, queryFn: api.p2pIndex.settings });
}

export function useSaveP2pSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: P2pSettingsUpdate) => api.p2pIndex.save(input),
    onSuccess: (view) => qc.setQueryData(key, view),
  });
}

export function usePublishP2pIndex() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.p2pIndex.publish(),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
}
