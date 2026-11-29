import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";

export const pluginKeys = { list: ["settings", "plugins"] as const, notification: ["notifications", "plugins"] as const };

/** Admin: installed plugins. Refetching rescans the plugins folder. */
export function usePlugins(enabled = true) {
  return useQuery({ queryKey: pluginKeys.list, queryFn: api.plugins.list, enabled });
}

export function useSetPluginEnabled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.plugins.setEnabled(id, enabled),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: pluginKeys.list });
      void qc.invalidateQueries({ queryKey: pluginKeys.notification });
    },
  });
}

export function useInstallPlugin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: Blob) => api.plugins.install(file),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: pluginKeys.list });
      void qc.invalidateQueries({ queryKey: pluginKeys.notification });
    },
  });
}

export function useRemovePlugin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.plugins.remove(id),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: pluginKeys.list });
      void qc.invalidateQueries({ queryKey: pluginKeys.notification });
    },
  });
}

/** Enabled notification plugins (any user). */
export function useNotificationPlugins() {
  return useQuery({ queryKey: pluginKeys.notification, queryFn: api.notifications.plugins, staleTime: 60_000 });
}
