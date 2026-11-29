import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LoginResult, PublicUser } from "@hivelive/shared";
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
    onSuccess: (result: LoginResult) => {
      if (!("user" in result)) return;
      qc.setQueryData(authKeys.me, result.user);
      // Whether this admin still has first-run setup to do.
      void qc.invalidateQueries({ queryKey: authKeys.status });
    },
  });
}

export function useSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.setup,
    onSuccess: ({ user }) => {
      qc.setQueryData(authKeys.me, user);
      // A new install: first-run setup is next (addendum 2, phase E).
      qc.setQueryData(authKeys.status, { setupRequired: false, user, firstRun: true });
    },
  });
}

export function useLoginTotp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.loginTotp,
    onSuccess: ({ user }) => {
      qc.setQueryData(authKeys.me, user);
      void qc.invalidateQueries({ queryKey: authKeys.status });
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
