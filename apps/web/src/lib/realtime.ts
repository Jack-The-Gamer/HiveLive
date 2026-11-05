import { useSyncExternalStore } from "react";
import { io, type Socket } from "socket.io-client";

/** One Socket.IO connection per tab, authenticated by the session cookie. */
let socket: Socket | null = null;
let connected = false;
const listeners = new Set<() => void>();

function setConnected(value: boolean) {
  connected = value;
  for (const l of listeners) l();
}

export function connectRealtime(): Socket {
  if (!socket) {
    socket = io({ path: "/socket.io", withCredentials: true });
    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
  }
  return socket;
}

export function disconnectRealtime(): void {
  socket?.disconnect();
  socket = null;
  setConnected(false);
}

export function useRealtimeConnected(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => connected,
  );
}
