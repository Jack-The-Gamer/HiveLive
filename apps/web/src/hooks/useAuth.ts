import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicUser } from "@hivelive/shared";
import { api } from "../lib/api";

export const authKeys = {
  status: ["auth", "status"] as const,
  me: ["auth", "me"] as const,
};

export function useAuthStatus() {
  return useQuery({ queryKey: authKeys.status, queryFn: api.authStatus, staleTime: Infinity });
}

/** The signed-in user, or null when signed out. */
export function useCurrentUser() {
  return useQuery({
    queryKey: authKeys.me,
    // The status route answers signed out too (null), where /auth/me would be a 401 in the console.
    queryFn: async (): Promise<PublicUser | null> => (await api.authStatus()).user,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.login,
    onSuccess: ({ user }) => qc.setQueryData(authKeys.me, user),
  });
}

export function useSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.setup,
    onSuccess: ({ user }) => {
      qc.setQueryData(authKeys.me, user);
      qc.setQueryData(authKeys.status, { setupRequired: false, user });
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      qc.setQueryData(authKeys.me, null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "auth" });
    },
  });
}
