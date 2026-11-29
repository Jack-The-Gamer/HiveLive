import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { disableTotpSchema, totpCodeSchema } from "@hivelive/shared";
import { authKeys } from "../../hooks/useAuth";
import { ApiError, api } from "../../lib/api";
import { Button, FormAlert, TextField } from "../ui";

/** Two-factor for the signed-in account. */
export function AccountSettings({ totpEnabled }: { totpEnabled: boolean }) {
  const qc = useQueryClient();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = useMutation({
    mutationFn: api.totpStart,
    onSuccess: (data) => {
      setError(null);
      setRecovery(null);
      setSetup(data);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "Couldn't start two-factor"),
  });
  const confirm = useMutation({
    mutationFn: api.totpConfirm,
    onSuccess: (data) => {
      setSetup(null);
      setRecovery(data.recoveryCodes);
      void qc.invalidateQueries({ queryKey: authKeys.me });
      void qc.invalidateQueries({ queryKey: authKeys.status });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "That code wasn't accepted"),
  });
  const disable = useMutation({
    mutationFn: api.totpDisable,
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: authKeys.me });
      void qc.invalidateQueries({ queryKey: authKeys.status });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "Couldn't turn two-factor off"),
  });

  function onConfirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = totpCodeSchema.safeParse({ code: new FormData(e.currentTarget).get("code") });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Enter the code");
    setError(null);
    confirm.mutate(parsed.data.code);
  }

  function onDisable(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const parsed = disableTotpSchema.safeParse({ password: form.get("password"), code: form.get("code") });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Enter your password and a code");
    setError(null);
    disable.mutate(parsed.data);
  }

  return (
    <section aria-labelledby="account-heading" className="space-y-4">
      <div>
        <h2 id="account-heading" className="text-lg font-semibold">
          Account
        </h2>
        <p className="text-sm text-zinc-400">
          Two-factor asks for a code from an authenticator app after your password. Five wrong attempts lock the account
          for 15 minutes.
        </p>
      </div>
      <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        {error && <FormAlert>{error}</FormAlert>}
        <p role="status" className="text-sm text-zinc-400">
          {totpEnabled ? "Two-factor is on." : "Two-factor is off."}
        </p>
        {!totpEnabled && !setup && (
          <Button type="button" onClick={() => start.mutate()} disabled={start.isPending}>
            {start.isPending ? "Starting…" : "Turn on two-factor"}
          </Button>
        )}
        {setup && (
          <form onSubmit={onConfirm} className="space-y-3">
            <p className="text-sm text-zinc-300">
              Add this key to your authenticator app, then enter the 6-digit code it shows.
            </p>
            <p className="break-all font-mono text-sm text-amber-300">{setup.secret}</p>
            <p className="break-all text-sm text-zinc-400">{setup.uri}</p>
            <TextField label="Authentication code" name="code" autoComplete="one-time-code" inputMode="numeric" />
            <Button type="submit" disabled={confirm.isPending}>
              {confirm.isPending ? "Checking…" : "Confirm"}
            </Button>
          </form>
        )}
        {recovery && (
          <div className="space-y-2">
            <p className="text-sm text-zinc-300">Save these recovery codes. Each one works once, and they aren't shown again.</p>
            <ul className="grid grid-cols-2 gap-2 font-mono text-sm text-zinc-200">
              {recovery.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </div>
        )}
        {totpEnabled && (
          <form onSubmit={onDisable} className="space-y-3">
            <TextField label="Password" name="password" type="password" autoComplete="current-password" />
            <TextField label="Authentication code" name="code" autoComplete="one-time-code" />
            <Button type="submit" variant="secondary" disabled={disable.isPending}>
              {disable.isPending ? "Turning off…" : "Turn off two-factor"}
            </Button>
          </form>
        )}
      </div>
    </section>
  );
}
