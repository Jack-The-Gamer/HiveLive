import { existsSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";
import { API_PREFIX } from "@hivelive/shared";
import type { NotFoundFallback } from "./lib/errors.js";

/** The same headers docker/Caddyfile sets (blueprint §12: scripts, media and API calls only from this server). */
const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

/**
 * Serves the built web app (apps/web/dist) next to the API, for lite mode's single process (the Docker setup
 * uses Caddy instead). Returns the 404 fallback that gives other non-API GETs index.html, so the app's own
 * routes work on reload.
 */
export async function serveWeb(app: FastifyInstance, root: string): Promise<NotFoundFallback> {
  if (!existsSync(join(root, "index.html"))) {
    throw new Error(`WEB_ROOT has no index.html: ${root}. Build the web app first: pnpm --filter @hivelive/web build`);
  }
  app.addHook("onSend", async (_req, reply) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
  });
  await app.register(fastifyStatic, {
    root,
    // Routes for the files in the build, made once at startup.
    wildcard: false,
    setHeaders: (res, path) => {
      // Vite names these by content hash.
      if (/[\\/]assets[\\/]/.test(path)) void res.header("Cache-Control", "public, max-age=31536000, immutable");
    },
  });
  return (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    if (path === API_PREFIX || path.startsWith(`${API_PREFIX}/`) || path.startsWith("/socket.io")) return false;
    void reply.header("Cache-Control", "no-cache").sendFile("index.html");
    return true;
  };
}
