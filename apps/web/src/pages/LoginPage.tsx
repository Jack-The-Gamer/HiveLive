import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { issuesToFields, loginRequestSchema } from "@hivelive/shared";
import { AuthLayout } from "../components/AuthLayout";
import { Button, FormAlert, TextField } from "../components/ui";
import { useAuthStatus, useLogin } from "../hooks/useAuth";
import { ApiError } from "../lib/api";

export function LoginPage() {
  const status = useAuthStatus();
  const login = useLogin();
  const [fields, setFields] = useState<Record<string, string>>({});

  if (status.data?.setupRequired) return <Navigate to="/setup" replace />;

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const parsed = loginRequestSchema.safeParse({ username: form.get("username"), password: form.get("password") });
    if (!parsed.success) return setFields(issuesToFields(parsed.error.issues));
    setFields({});
    // On success the signed-in user is cached and GuestOnly redirects.
    login.mutate(parsed.data);
  }

  const apiError = login.error instanceof ApiError ? login.error : null;

  return (
    <AuthLayout title="Sign in" subtitle="Welcome back to your media hub.">
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {login.error && <FormAlert>{apiError?.message ?? "Couldn't reach the server. Try again."}</FormAlert>}
        <TextField label="Username" name="username" autoComplete="username" autoFocus error={fields.username} />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          error={fields.password}
        />
        <Button type="submit" className="w-full" disabled={login.isPending}>
          {login.isPending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </AuthLayout>
  );
}
