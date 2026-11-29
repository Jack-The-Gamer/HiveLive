import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { issuesToFields, loginRequestSchema, totpCodeSchema } from "@hivelive/shared";
import { AuthLayout } from "../components/AuthLayout";
import { Button, FormAlert, TextField } from "../components/ui";
import { useAuthStatus, useLogin, useLoginTotp } from "../hooks/useAuth";
import { ApiError } from "../lib/api";

export function LoginPage() {
  const status = useAuthStatus();
  const login = useLogin();
  const totp = useLoginTotp();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [codeStep, setCodeStep] = useState(false);

  if (status.data?.setupRequired) return <Navigate to="/setup" replace />;

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const parsed = loginRequestSchema.safeParse({ username: form.get("username"), password: form.get("password") });
    if (!parsed.success) return setFields(issuesToFields(parsed.error.issues));
    setFields({});
    login.mutate(parsed.data, {
      onSuccess: (result) => {
        if ("totpRequired" in result) setCodeStep(true);
      },
    });
  }

  function onCode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const parsed = totpCodeSchema.safeParse({ code: form.get("code") });
    if (!parsed.success) return setFields(issuesToFields(parsed.error.issues));
    setFields({});
    totp.mutate(parsed.data.code);
  }

  const pending = login.isPending || totp.isPending;
  const error = (codeStep ? totp.error : login.error) instanceof ApiError ? ((codeStep ? totp.error : login.error) as ApiError) : codeStep ? totp.error : login.error;

  if (codeStep) {
    return (
      <AuthLayout title="Two-factor code" subtitle="Enter the code from your authenticator app, or a recovery code.">
        <form key="totp" onSubmit={onCode} className="space-y-4" noValidate>
          {error && <FormAlert>{error instanceof ApiError ? error.message : "Couldn't reach the server. Try again."}</FormAlert>}
          <TextField
            label="Authentication code"
            name="code"
            autoComplete="one-time-code"
            inputMode="numeric"
            autoFocus
            error={fields.code}
          />
          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "Checking…" : "Continue"}
          </Button>
          <button type="button" className="min-h-6 py-2 text-sm text-zinc-400 underline" onClick={() => setCodeStep(false)}>
            Use a different account
          </button>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Sign in" subtitle="Welcome back to your media hub.">
      <form key="password" onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <FormAlert>{error instanceof ApiError ? error.message : "Couldn't reach the server. Try again."}</FormAlert>}
        <TextField label="Username" name="username" autoComplete="username" autoFocus error={fields.username} />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          error={fields.password}
        />
        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </AuthLayout>
  );
}
