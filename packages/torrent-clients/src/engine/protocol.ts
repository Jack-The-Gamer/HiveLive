/** Messages between EngineProcess (HiveLive) and host.ts (the engine's process). */
import type { TorrentEngineError } from "./engine.js";

export interface EngineHostOptions {
  previewRoot: string;
  port?: number;
  discovery?: "public" | "magnet-peers";
  metadataTimeoutMs?: number;
  saveEveryMs?: number;
  /** Whether downloads are saved (through the parent's store). */
  store: boolean;
  /** The connection to bind to (its OS name), or null for any. */
  network: string | null;
  /** Ask the router to forward the incoming peer port. */
  mapPort?: boolean;
  /** How often the kill switch looks at the connection. */
  checkEveryMs?: number;
}

export type ParentMessage =
  | { t: "call"; id: number; method: string; args: unknown[] }
  | { t: "store-ok"; id: number; value: unknown }
  | { t: "store-err"; id: number; message: string };

export type HostMessage =
  | { t: "ready" }
  | { t: "log"; message: string }
  | { t: "ok"; id: number; value: unknown }
  | { t: "err"; id: number; message: string; code?: TorrentEngineError["code"] }
  | { t: "store"; id: number; op: "all" | "save" | "remove"; arg?: unknown }
  /** A download's progress. Typed as DownloadInfo where it's handled; kept loose here so this file doesn't load the engine. */
  | { t: "download"; info: object };
