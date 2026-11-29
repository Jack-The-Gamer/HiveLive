// Just the parts of WebTorrent 3 and parse-torrent that HiveLive uses (neither ships types).

declare module "webtorrent" {
  import type { EventEmitter } from "node:events";
  import type { Readable } from "node:stream";

  export interface ClientOptions {
    torrentPort?: number;
    dht?: boolean;
    tracker?: boolean;
    lsd?: boolean;
    utPex?: boolean;
    utp?: boolean;
    natUpnp?: boolean;
    natPmp?: boolean;
    webSeeds?: boolean;
    maxConns?: number;
    downloadLimit?: number;
    uploadLimit?: number;
  }

  export interface AddOptions {
    path?: string;
    announce?: string[];
    /** Start with nothing selected: only what's streamed (or selected) downloads. */
    deselect?: boolean;
    destroyStoreOnDestroy?: boolean;
    strategy?: "sequential" | "rarest";
    /** Pieces already on disk (from an earlier run): they aren't checked again. */
    bitfield?: Uint8Array;
  }

  export interface TorrentFile {
    name: string;
    path: string;
    length: number;
    offset: number;
    downloaded: number;
    progress: number;
    done: boolean;
    select(priority?: number): void;
    deselect(): void;
    createReadStream(opts?: { start?: number; end?: number }): Readable;
  }

  export interface Torrent extends EventEmitter {
    infoHash: string;
    name: string;
    files: TorrentFile[];
    pieceLength: number;
    length: number;
    ready: boolean;
    done: boolean;
    destroyed: boolean;
    downloadSpeed: number;
    uploadSpeed: number;
    /** 0..1 */
    progress: number;
    /** Bytes uploaded since this torrent was added (this run). */
    uploaded: number;
    /** Milliseconds, Infinity when unknown. */
    timeRemaining: number;
    /** The .torrent file, once the metadata is known. */
    torrentFile: Uint8Array | null;
    numPeers: number;
    bitfield: { get(index: number): boolean; buffer: Uint8Array } | null;
    pieces: unknown[];
    addPeer(addr: string): boolean;
    deselect(start: number, end: number): void;
    destroy(opts?: { destroyStore?: boolean }, cb?: (err?: Error) => void): void;
  }

  export interface ClientDht {
    lookup(infoHash: string, cb?: (err: Error | null) => void): void;
    on(event: "peer", listener: (peer: { host: string; port: number }, infoHash: Uint8Array | string) => void): void;
    removeListener(event: "peer", listener: (peer: { host: string; port: number }, infoHash: Uint8Array | string) => void): void;
  }

  export default class WebTorrent extends EventEmitter {
    constructor(opts?: ClientOptions);
    torrentPort: number;
    torrents: Torrent[];
    destroyed: boolean;
    /** Absent when the client was started without the DHT. */
    dht?: ClientDht | false;
    add(torrentId: string | Uint8Array, opts?: AddOptions): Torrent;
    get(torrentId: string): Promise<Torrent | null>;
    /** Bytes per second for the whole client; -1 turns the limit off. */
    throttleDownload(rate: number): void;
    throttleUpload(rate: number): void;
    destroy(cb?: (err?: Error) => void): void;
  }
}

declare module "parse-torrent" {
  export default function parseTorrent(torrentId: string | Uint8Array): Promise<{ infoHash: string; name?: string }>;
}
