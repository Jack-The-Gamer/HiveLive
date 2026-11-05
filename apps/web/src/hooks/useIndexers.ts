import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { IndexerInput, IndexerUpdate } from "@hivelive/shared";
import { api } from "../lib/api";

const key = ["settings", "indexers"] as const;

export function useIndexers() {
  return useQuery({ queryKey: key, queryFn: api.indexers.list });
}

/** Any indexer change also invalidates cached search results. */
function useInvalidate() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: ["search"] })]);
}

export function useCreateIndexer() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: IndexerInput) => api.indexers.create(input), onSuccess: invalidate });
}

export function useUpdateIndexer() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, ...input }: IndexerUpdate & { id: string }) => api.indexers.update(id, input),
    onSuccess: invalidate,
  });
}

export function useDeleteIndexer() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => api.indexers.remove(id), onSuccess: invalidate });
}

export function useTestSavedIndexer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.indexers.testSaved(id),
    // Health status changes either way.
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
}
