import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { issuesToFields, setupRequestSchema } from "@hivelive/shared";
import { AuthLayout } from "../components/AuthLayout";
import { Button, CheckboxField, FormAlert, TextField } from "../components/ui";
import { useAuthStatus, useSetup } from "../hooks/useAuth";
import { ApiError } from "../lib/api";

export function SetupPage() {
  const status = useAuthStatus();
  const setup = useSetup();
  const [fields, setFields] = useState<Record<string, string>>({});

  if (status.data && !status.data.setupRequired) return <Navigate to="/login" replace />;

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const parsed = setupRequestSchema.safeParse({
      username: form.get("username"),
      password: form.get("password"),
      acknowledgeResponsibility: form.get("acknowledge") === "on",
    });
    const errors = parsed.success ? {} : issuesToFields(parsed.error.issues);
    if (form.get("password") !== form.get("confirmPassword")) errors.confirmPassword = "Passwords don't match";
    setFields(errors);
    if (!parsed.success || errors.confirmPassword) return;

    // On success the signed-in user is cached and GuestOnly redirects.
    setup.mutate(parsed.data);
  }

  const apiError = setup.error instanceof ApiError ? setup.error : null;
  const allFields = { ...apiError?.fields, ...fields };

  return (
    <AuthLayout title="Welcome to HiveLive" subtitle="Create the admin account for this server. You can add more people later.">
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {setup.error && <FormAlert>{apiError?.message ?? "Couldn't reach the server. Try again."}</FormAlert>}
        <TextField label="Username" name="username" autoComplete="username" autoFocus error={allFields.username} />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          error={allFields.password}
        />
        <TextField
          label="Confirm password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          error={allFields.confirmPassword}
        />
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-4">
          <CheckboxField name="acknowledge" error={allFields.acknowledgeResponsibility}>
            HiveLive comes with no content sources. I'm responsible for the indexers I add and for making sure
            what I download is legal where I live.
          </CheckboxField>
        </div>
        <Button type="submit" className="w-full" disabled={setup.isPending}>
          {setup.isPending ? "Creating account…" : "Create admin account"}
        </Button>
      </form>
    </AuthLayout>
  );
}
