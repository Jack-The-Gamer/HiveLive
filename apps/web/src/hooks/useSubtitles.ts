import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PlaybackInfo, SubtitleSearchResult, SubtitleSettingsInput } from "@hivelive/shared";
import { api } from "../lib/api";

export function useSubtitleSearch(fileId: string, language: string, enabled: boolean) {
  return useQuery({
    queryKey: ["subtitles", "search", fileId, language],
    queryFn: () => api.subtitles.search(fileId, language),
    enabled,
    staleTime: 10 * 60_000,
  });
}

/** Downloads a subtitle and adds it to the player's track list. */
export function useDownloadSubtitle(fileId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (result: SubtitleSearchResult) => api.subtitles.download(fileId, result),
    onSuccess: (track) =>
      qc.setQueryData<PlaybackInfo>(["library", "playback", fileId], (old) =>
        old && !old.subtitles.some((t) => t.id === track.id)
          ? { ...old, subtitles: [...old.subtitles, track], file: { ...old.file, subtitleLanguages: [...new Set([...old.file.subtitleLanguages, track.language])] } }
          : old,
      ),
  });
}

export function useSubtitleSettings() {
  return useQuery({ queryKey: ["settings", "subtitles"], queryFn: api.subtitles.settings });
}

export function useSaveSubtitleSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SubtitleSettingsInput) => api.subtitles.saveSettings(input),
    onSuccess: (data) => qc.setQueryData(["settings", "subtitles"], data),
  });
}

export function useRemoveSubtitleSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.subtitles.removeSettings,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings", "subtitles"] }),
  });
}
