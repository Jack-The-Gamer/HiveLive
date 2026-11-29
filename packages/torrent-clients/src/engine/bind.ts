/**
 * Pins this process's networking to one local address: the VPN connection's (addendum 3). Only the torrent
 * engine's own process (host.ts) uses this, before WebTorrent loads: it patches Node's net and dgram for the whole
 * process, which HiveLive's main process must never have.
 *   - Outgoing TCP (peers, HTTP/HTTPS trackers, web seeds): the address becomes the connection's local address.
 *   - Listening (incoming peers) and UDP (DHT, UDP trackers; including UDP sockets bound implicitly on first send):
 *     bound to the address instead of every interface.
 *   - Loopback and explicitly chosen hosts are left alone (the 127.0.0.1 file server for FFmpeg).
 * With the address cleared (the connection is down), everything binds to an address no machine has, so it fails
 * instead of going out another way; the engine is suspended then too, so it opens nothing. What JavaScript can't
 * reach (native uTP, WebRTC) is switched off by the engine while bound.
 */
import dgram from "node:dgram";
import net from "node:net";

/** TEST-NET-1 (RFC 5737), for documentation only: never a local address, so binding to it fails. */
const NOWHERE = "192.0.2.1";

let current: string | null = null;
let installed = false;

/** Sets the address everything binds to, or null for none (nothing gets out). The first call installs the patches. */
export function bindTo(address: string | null): void {
  install();
  current = address ?? NOWHERE;
}

export function boundAddress(): string | null {
  return current === NOWHERE ? null : current;
}

const ANY = new Set(["0.0.0.0", "::", "", "0"]);
const isLoopback = (host: unknown) =>
  host === undefined || host === null || host === "localhost" || host === "::1" || (typeof host === "string" && host.startsWith("127."));

type ConnectOptions = { host?: string; localAddress?: string; path?: string };

function install() {
  if (installed) return;
  installed = true;

  // net.connect, tls.connect and http(s) agents all end up in Socket#connect, with options, a normalized
  // [options, callback] array, or (port, host, callback).
  const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    if (current) {
      const first = args[0];
      const options = (Array.isArray(first) ? first[0] : first) as ConnectOptions | number | string | undefined;
      if (options && typeof options === "object") {
        if (!options.path && !options.localAddress && !isLoopback(options.host)) options.localAddress = current;
      } else if (typeof options === "number" || (typeof options === "string" && /^\d+$/.test(options))) {
        const host = typeof args[1] === "string" ? args[1] : undefined;
        if (!isLoopback(host)) {
          const callback = args.find((a) => typeof a === "function");
          args = [{ port: Number(options), host, localAddress: current }, ...(callback ? [callback] : [])];
        }
      }
    }
    return connect.apply(this, args);
  } as typeof net.Socket.prototype.connect;

  const listen = net.Server.prototype.listen as (...args: unknown[]) => net.Server;
  net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
    if (current) {
      const first = args[0];
      if (first && typeof first === "object" && !("path" in first) && !("fd" in first) && !("handle" in first) && !(first instanceof net.Server)) {
        const options = first as { host?: string };
        if (options.host === undefined || ANY.has(options.host)) args[0] = { ...options, host: current };
      } else if (typeof first === "number" || first === undefined || (typeof first === "string" && /^\d+$/.test(first))) {
        if (typeof args[1] !== "string") args = [first ?? 0, current, ...args.slice(1)];
        else if (ANY.has(args[1])) args = [first, current, ...args.slice(2)];
      }
    }
    return listen.apply(this, args);
  } as typeof net.Server.prototype.listen;

  // Includes the implicit bind a UDP socket does on its first send (Node calls this.bind for it).
  const bind = dgram.Socket.prototype.bind as (...args: unknown[]) => dgram.Socket;
  dgram.Socket.prototype.bind = function (this: dgram.Socket, ...args: unknown[]) {
    if (current) {
      const first = args[0];
      if (first && typeof first === "object") {
        const options = first as { address?: string };
        if (!options.address || ANY.has(options.address)) args[0] = { ...options, address: current };
      } else {
        const port = typeof first === "number" ? first : typeof first === "string" ? Number(first) : 0;
        const given = typeof args[1] === "string" ? args[1] : undefined;
        const callback = args.find((a) => typeof a === "function");
        args = [{ port, address: given && !ANY.has(given) ? given : current }, ...(callback ? [callback] : [])];
      }
    }
    return bind.apply(this, args);
  } as typeof dgram.Socket.prototype.bind;
}
