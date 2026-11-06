import type { FastifyInstance } from "fastify";
import { Server } from "socket.io";
import type { ServerEvent } from "@hivelive/shared";
import { EVENTS_CHANNEL } from "@hivelive/shared/node";
import type { KeyValueStore } from "@hivelive/runtime";
import { SESSION_COOKIE } from "./auth/guard.js";
import { isAllowedOrigin, requestHost } from "./lib/origin.js";
import type { SessionStore } from "./auth/session-store.js";

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

/**
 * Socket.IO at /socket.io. Only signed-in browsers can connect (same session cookie as the REST API).
 * Events published by the API or worker (on Redis, or in-process in lite mode) are relayed to every connected browser, except ones with a
 * userId (your watch progress, notifications), which only reach that user's tabs and devices.
 */
export async function attachRealtime(app: FastifyInstance, deps: { kv: KeyValueStore; sessions: SessionStore; trustProxy: boolean; publicUrl: string | null }) {
  const io = new Server(app.server, {
    path: "/socket.io",
    serveClient: false,
    // Cross-site WebSocket hijacking: only pages served by this HiveLive may connect (see lib/origin.ts).
    allowRequest: (req, done) =>
      done(null, isAllowedOrigin(req.headers.origin, requestHost(req.headers, deps.trustProxy), deps.publicUrl)),
  });

  io.use(async (socket, next) => {
    const token = readCookie(socket.handshake.headers.cookie, SESSION_COOKIE);
    const session = token ? await deps.sessions.get(token) : null;
    if (!session) return next(new Error("UNAUTHENTICATED"));
    socket.data.userId = session.userId;
    next();
  });
  // A room per user, for events only they should get.
  io.on("connection", (socket) => void socket.join(`user:${socket.data.userId as string}`));

  const unsubscribe = await deps.kv.subscribe(EVENTS_CHANNEL, (message) => {
    try {
      const event = JSON.parse(message) as ServerEvent;
      if ("userId" in event) io.to(`user:${event.userId}`).emit(event.type, event);
      else io.emit(event.type, event);
    } catch (err) {
      app.log.warn({ err }, "dropped malformed realtime event");
    }
  });

  // Open sockets would otherwise keep fastify.close() waiting.
  app.addHook("preClose", async () => {
    io.disconnectSockets(true);
    io.engine.close();
  });
  app.addHook("onClose", async () => {
    await unsubscribe();
  });

  return io;
}
