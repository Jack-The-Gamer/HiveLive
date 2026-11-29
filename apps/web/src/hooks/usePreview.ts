import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PreviewView } from "@hivelive/shared";
import { api } from "../lib/api";
import { detectCaps } from "../lib/capabilities";

export const previewKeys = {
  support: ["preview", "support"] as const,
  settings: ["settings", "preview"] as const,
  session: (id: string) => ["preview", id] as const,
};

/** Whether "Stream" buttons should show (an admin turned previews on). */
export function usePreviewSupport() {
  return useQuery({ queryKey: previewKeys.support, queryFn: api.previews.support, staleTime: 60_000 });
}

/** A preview's state and download stats: polled quickly while it connects, then every 2 s for buffer health. */
export function usePreview(id: string) {
  return useQuery({
    queryKey: previewKeys.session(id),
    queryFn: () => api.previews.get(id, detectCaps()),
    retry: false,
    refetchInterval: (q) => {
      const state = q.state.data?.state;
      if (q.state.error || state === "failed") return false;
      return state === "ready" ? 2000 : 750;
    },
    refetchIntervalInBackground: true, // keeps the session alive while the tab is hidden
  });
}

export function useStartPreview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (resultId: string) => api.previews.start({ resultId }),
    onSuccess: (view) => qc.setQueryData(previewKeys.session(view.id), view),
  });
}

export function usePreviewActions(id: string) {
  const qc = useQueryClient();
  const set = (view: PreviewView) => qc.setQueryData(previewKeys.session(id), view);
  return {
    selectFile: useMutation({ mutationFn: (fileIndex: number) => api.previews.selectFile(id, fileIndex), onSuccess: set }),
    keep: useMutation({
      mutationFn: () => api.previews.keep(id),
      onSuccess: (view) => {
        set(view);
        void qc.invalidateQueries({ queryKey: ["downloads"] });
      },
    }),
  };
}

export function usePreviewSettings() {
  return useQuery({ queryKey: previewKeys.settings, queryFn: api.previews.settings });
}

export function useSavePreviewSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => api.previews.saveSettings(enabled),
    onSuccess: (view) => {
      qc.setQueryData(previewKeys.settings, view);
      qc.setQueryData(previewKeys.support, { enabled: view.enabled });
    },
  });
}
