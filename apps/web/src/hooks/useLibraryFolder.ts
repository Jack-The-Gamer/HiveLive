import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthStatus, LibraryFolderInput } from "@hivelive/shared";
import { api } from "../lib/api";
import { authKeys } from "./useAuth";
import { downloadKeys } from "./useDownloads";

export const libraryFolderKeys = {
  view: ["settings", "library"] as const,
  folders: (path: string | null) => ["settings", "library", "folders", path] as const,
  check: (path: string) => ["settings", "library", "check", path] as const,
};

/** The library folder, and the built-in client's download folder (admin). */
export function useLibraryFolder() {
  return useQuery({ queryKey: libraryFolderKeys.view, queryFn: api.libraryFolder.get });
}

export function useSaveLibraryFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LibraryFolderInput) => api.libraryFolder.save(input),
    onSuccess: (data) => {
      qc.setQueryData(libraryFolderKeys.view, data);
      // The built-in client's folder may have moved with it.
      void qc.invalidateQueries({ queryKey: downloadKeys.clientSettings, exact: true });
    },
  });
}

/** One level of the server's folders (null: the drives and starting points). */
export function useFolderListing(path: string | null) {
  return useQuery({
    queryKey: libraryFolderKeys.folders(path),
    queryFn: () => api.libraryFolder.folders(path),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** Whether a folder can be the library, and where downloads should go with it. */
export function useFolderCheck(path: string) {
  return useQuery({
    queryKey: libraryFolderKeys.check(path),
    queryFn: () => api.libraryFolder.check(path),
    enabled: path.trim().length > 0,
    retry: false,
  });
}

export function useCreateFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.libraryFolder.createFolder,
    onSuccess: (_data, input) => void qc.invalidateQueries({ queryKey: libraryFolderKeys.folders(input.parent) }),
  });
}

/** Done with (or skipping) first-run setup: the admin isn't sent there again. */
export function useFinishFirstRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.libraryFolder.finishFirstRun,
    onSuccess: () => qc.setQueryData<AuthStatus>(authKeys.status, (old) => old && { ...old, firstRun: false }),
  });
}
