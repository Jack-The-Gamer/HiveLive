import {
  API_PREFIX,
  type ApiErrorBody,
  type AuthStatus,
  type LoginRequest,
  type PublicUser,
  type SetupRequest,
} from "@hivelive/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_PREFIX}${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;

  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? `HTTP_${res.status}`,
      err?.message ?? `Request failed (${res.status})`,
      err?.fields,
    );
  }
  return data as T;
}

export const api = {
  authStatus: () => request<AuthStatus>("GET", "/auth/status"),
  me: () => request<{ user: PublicUser }>("GET", "/auth/me"),
  login: (input: LoginRequest) => request<{ user: PublicUser }>("POST", "/auth/login", input),
  setup: (input: SetupRequest) => request<{ user: PublicUser }>("POST", "/auth/setup", input),
  logout: () => request<void>("POST", "/auth/logout"),
};
