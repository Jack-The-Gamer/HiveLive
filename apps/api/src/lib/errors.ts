import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { issuesToFields, type ApiErrorBody } from "@hivelive/shared";

/** Throw from a route to send a specific status + error code (and, optionally, messages for form fields). */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

function body(code: string, message: string, fields?: Record<string, string>): ApiErrorBody {
  return { error: fields ? { code, message, fields } : { code, message } };
}

/** Lets the served web app answer unknown non-API paths (see web.ts); returns true if it did. */
export type NotFoundFallback = (req: FastifyRequest, reply: FastifyReply) => boolean;

export function registerErrorHandling(app: FastifyInstance, fallback?: NotFoundFallback): void {
  app.setErrorHandler((err: FastifyError | ZodError | HttpError, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send(body("VALIDATION_FAILED", "Some fields are invalid", issuesToFields(err.issues)));
    }

    const status = "statusCode" in err && typeof err.statusCode === "number" ? err.statusCode : 500;
    // HttpErrors are deliberate, so their message is shown even for 5xx (e.g. 502 "qBittorrent is down").
    if (status >= 500 && !(err instanceof HttpError)) {
      req.log.error({ err }, "request failed");
      return reply.code(500).send(body("INTERNAL", "Something went wrong"));
    }
    const code = "code" in err && typeof err.code === "string" ? err.code : "BAD_REQUEST";
    return reply.code(status).send(body(code, err.message, err instanceof HttpError ? err.fields : undefined));
  });

  app.setNotFoundHandler((req, reply) => {
    if (fallback?.(req, reply)) return;
    reply.code(404).send(body("NOT_FOUND", `No route for ${req.method} ${req.url}`));
  });
}
