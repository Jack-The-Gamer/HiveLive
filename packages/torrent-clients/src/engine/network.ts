/** This machine's network connections, for choosing the one torrents use (addendum 3). */
import { networkInterfaces } from "node:os";

export interface NetworkConnection {
  /** The operating system's name for it ("WireGuard", "Ethernet", "wg0", "tun0", "utun3"). */
  name: string;
  /** Its IPv4 address, or null when it has none (down, or IPv6 only). */
  address: string | null;
}

/** Connections other than loopback, with their IPv4 address. */
export function networkConnections(): NetworkConnection[] {
  const list: NetworkConnection[] = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (!addresses || addresses.every((a) => a.internal)) continue;
    list.push({ name, address: ipv4Of(addresses) });
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

/** What the kill switch says while the chosen connection is down. */
export function connectionDownReason(name: string): string {
  return `The network connection "${name}" is down, so torrents are paused.`;
}

/** The IPv4 address a connection has right now, or null if it's missing or has none. */
export function networkAddress(name: string): string | null {
  return ipv4Of(networkInterfaces()[name] ?? []);
}

function ipv4Of(addresses: ReturnType<typeof networkInterfaces>[string] & object): string | null {
  // family is a number (4) in some Node 18 releases.
  const found = addresses.find((a) => !a.internal && (a.family === "IPv4" || (a.family as unknown) === 4));
  return found?.address ?? null;
}
