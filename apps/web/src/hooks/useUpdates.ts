import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import type { UpdateStatusView } from "@hivelive/shared";
import { api } from "../lib/api";

export const updateKeys = { status: ["settings", "updates"] as const };

/**
 * The update this browser tab started (addendum 4), kept in sessionStorage so it survives the page reloading
 * while HiveLive restarts: { version, since }.
 */
const UPDATING_KEY = "hl:updating-to";
const listeners = new Set<() => void>();

export interface UpdatingTo {
  version: string;
  /** When it started (ms), to give up waiting after a while. */
  since: number;
}

export function setUpdatingTo(value: UpdatingTo | null) {
  if (value) sessionStorage.setItem(UPDATING_KEY, JSON.stringify(value));
  else sessionStorage.removeItem(UPDATING_KEY);
  for (const listener of listeners) listener();
}

/** The raw string, so React sees the same value until it changes. */
function useUpdatingToRaw(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sessionStorage.getItem(UPDATING_KEY),
  );
}

export function useUpdatingTo(): UpdatingTo | null {
  const raw = useUpdatingToRaw();
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UpdatingTo;
  } catch {
    return null;
  }
}

const busy = (data: UpdateStatusView | undefined) => data?.install.state === "downloading" || data?.install.state === "installing";

/**
 * Admins only: this version and the latest release. The server asks GitHub at most once a day. While an update
 * downloads, installs or restarts HiveLive, it's asked every 2 seconds (an error then just means HiveLive is
 * restarting).
 */
export function useUpdateStatus(isAdmin: boolean) {
  const updating = useUpdatingToRaw();
  return useQuery({
    queryKey: updateKeys.status,
    queryFn: api.updates.status,
    enabled: isAdmin,
    staleTime: 3_600_000,
    retry: false,
    refetchInterval: (query) => (updating || busy(query.state.data) ? 2000 : false),
  });
}

export function useCheckForUpdates() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: api.updates.check, onSuccess: (data) => qc.setQueryData(updateKeys.status, data) });
}

export function useSaveUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (enabled: boolean) => api.updates.save(enabled), onSuccess: (data) => qc.setQueryData(updateKeys.status, data) });
}

/** Starts installing a release; the page reloads once HiveLive is back on it (UpdateProgress). */
export function useInstallUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) => api.updates.install(version),
    onSuccess: (data, version) => {
      qc.setQueryData(updateKeys.status, data);
      setUpdatingTo({ version, since: Date.now() });
    },
  });
}
