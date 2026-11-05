export const API_PREFIX = "/api/v1";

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
    redis: boolean;
  };
}
