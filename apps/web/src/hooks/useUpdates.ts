import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";

export const updateKeys = { status: ["settings", "updates"] as const };

/** Admins only: this version and the latest release. The server asks GitHub at most once a day. */
export function useUpdateStatus(isAdmin: boolean) {
  return useQuery({ queryKey: updateKeys.status, queryFn: api.updates.status, enabled: isAdmin, staleTime: 3_600_000, retry: false });
}

export function useCheckForUpdates() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: api.updates.check, onSuccess: (data) => qc.setQueryData(updateKeys.status, data) });
}

export function useSaveUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (enabled: boolean) => api.updates.save(enabled), onSuccess: (data) => qc.setQueryData(updateKeys.status, data) });
}
