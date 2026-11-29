import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createUserSchema } from "@hivelive/shared";
import { ApiError, api } from "../../lib/api";
import { Button, FormAlert, TextField } from "../ui";

const usersKey = ["settings", "users"] as const;

/** Admin: the accounts on this HiveLive. */
export function PeopleSettings({ selfId }: { selfId: string }) {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: usersKey, queryFn: api.users });
  const [message, setMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: api.createUser,
    onSuccess: () => {
      setFormError(null);
      setMessage("Account added.");
      void qc.invalidateQueries({ queryKey: usersKey });
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : "Couldn't add that account"),
  });
  const remove = useMutation({
    mutationFn: api.deleteUser,
    onSuccess: () => {
      setMessage("Account removed.");
      void qc.invalidateQueries({ queryKey: usersKey });
    },
    onError: (err) => setMessage(err instanceof ApiError ? err.message : "Couldn't remove that account"),
  });
  const unlock = useMutation({
    mutationFn: api.unlockUser,
    onSuccess: () => void qc.invalidateQueries({ queryKey: usersKey }),
  });
  const disableTotp = useMutation({
    mutationFn: api.disableUserTotp,
    onSuccess: () => void qc.invalidateQueries({ queryKey: usersKey }),
  });

  function onAdd(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const parsed = createUserSchema.safeParse({ username: data.get("username"), password: data.get("password") });
    if (!parsed.success) return setFormError(parsed.error.issues[0]?.message ?? "Check the username and password");
    setFormError(null);
    const form = e.currentTarget;
    create.mutate(parsed.data, { onSuccess: () => form.reset() });
  }

  return (
    <section aria-labelledby="people-heading" className="space-y-4">
      <div>
        <h2 id="people-heading" className="text-lg font-semibold">
          People
        </h2>
        <p className="text-sm text-zinc-400">
          Members can search, watch and follow shows. They can't change server settings. A locked account tried to sign in
          too many times.
        </p>
      </div>
      <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        {error && <FormAlert>{error instanceof ApiError ? error.message : "Couldn't load accounts"}</FormAlert>}
        {message && (
          <p role="status" className="text-sm text-zinc-400">
            {message}
          </p>
        )}
        <ul className="divide-y divide-zinc-800">
          {data?.users.map((user) => (
            <li key={user.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <p className="font-medium">{user.username}</p>
                <p className="text-sm text-zinc-400">
                  {user.role === "ADMIN" ? "Admin" : "Member"}
                  {user.totpEnabled ? " · Two-factor on" : ""}
                  {user.locked ? " · Locked" : ""}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {user.locked && (
                  <Button type="button" variant="secondary" onClick={() => unlock.mutate(user.id)}>
                    Unlock
                  </Button>
                )}
                {user.totpEnabled && (
                  <Button type="button" variant="secondary" onClick={() => disableTotp.mutate(user.id)}>
                    Turn off two-factor
                  </Button>
                )}
                {user.id !== selfId && (
                  <Button type="button" variant="danger" onClick={() => remove.mutate(user.id)}>
                    Remove
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
        <form onSubmit={onAdd} className="space-y-3 border-t border-zinc-800 pt-4">
          {formError && <FormAlert>{formError}</FormAlert>}
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="Username" name="username" autoComplete="off" />
            <TextField label="Password" name="password" type="password" autoComplete="new-password" />
          </div>
          <Button type="submit" disabled={create.isPending}>
            {create.isPending ? "Adding…" : "Add member"}
          </Button>
        </form>
      </div>
    </section>
  );
}
