export const API_PREFIX = "/api/v1";

/** The URL a browser should use for a remote provider image (or null): always through the API's image cache. */
export function cachedImageUrl(remote: string | null | undefined): string | null {
  return remote ? `${API_PREFIX}/images?u=${encodeURIComponent(remote)}` : null;
}

/** Error body returned by every failing API route. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    /** Field-level validation messages, keyed by field path. */
    fields?: Record<string, string>;
  };
}

/** Turns zod issues into { "field.path": "first message" }, used by both API and web forms. */
export function issuesToFields(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.map(String).join(".") || "_";
    fields[key] ??= issue.message;
  }
  return fields;
}

export interface HealthResponse {
  status: "ok" | "degraded";
  checks: {
    database: boolean;
    /** Absent in lite mode, which has no Redis. */
    redis?: boolean;
  };
}
