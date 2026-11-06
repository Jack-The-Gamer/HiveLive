import type { FastifyInstance } from "fastify";
import { HttpError } from "./errors.js";

/**
 * Blocks cross-site request forgery that SameSite cookies miss. SameSite=Lax ignores ports, so a page served by
 * another app on the same host (http://nas:5000 next to HiveLive on http://nas:8080) counts as the same site,
 * and its requests to HiveLive would carry the sign-in cookie. Browsers send Origin on every such request, so a
 * state-changing request or socket connection whose Origin isn't HiveLive's own address is refused.
 *
 * Requests without Origin (curl, scripts, the app's own same-origin GETs) are allowed: forgery needs a browser,
 * and browsers always send it cross-origin.
 */
export function isAllowedOrigin(origin: string | undefined, host: string | undefined, publicUrl: string | null): boolean {
  if (origin === undefined) return true;
  let from: URL;
  try {
    from = new URL(origin); // "null" (sandboxed frames, file://) doesn't parse
  } catch {
    return false;
  }
  if (host && from.host.toLowerCase() === host.toLowerCase()) return true;
  if (publicUrl) {
    try {
      if (from.origin === new URL(publicUrl).origin) return true;
    } catch {
      // config validates it as a URL
    }
  }
  return false;
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The Host the browser used: X-Forwarded-Host's first entry behind a trusted proxy. */
export function requestHost(headers: Record<string, string | string[] | undefined>, trustProxy: boolean): string | undefined {
  const forwarded = trustProxy ? headers["x-forwarded-host"] : undefined;
  const raw = [forwarded ?? headers.host].flat()[0];
  return raw?.split(",")[0]?.trim();
}

export function registerOriginCheck(app: FastifyInstance, opts: { trustProxy: boolean; publicUrl: string | null }) {
  app.addHook("onRequest", async (req) => {
    if (!UNSAFE.has(req.method)) return;
    const origin = req.headers.origin;
    if (isAllowedOrigin(origin, requestHost(req.headers, opts.trustProxy), opts.publicUrl)) return;
    throw new HttpError(
      403,
      "CROSS_ORIGIN",
      `Refused a request from ${origin}, which isn't this HiveLive. If you open HiveLive through a reverse proxy that changes the address, set HIVELIVE_PUBLIC_URL to the address you use.`,
    );
  });
}
