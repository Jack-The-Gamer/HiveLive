declare module "bittorrent-dht" {
  import { EventEmitter } from "node:events";

  interface DhtPeer {
    host: string;
    port: number;
  }

  class DHT extends EventEmitter {
    listen(port?: number, callback?: () => void): void;
    lookup(infoHash: Buffer, callback?: (err: Error | null) => void): void;
    announce(infoHash: Buffer, port: number, callback?: (err: Error | null) => void): void;
    address(): { address: string; port: number } | null;
    destroy(callback?: () => void): void;
    on(event: "peer", listener: (peer: DhtPeer, infoHash: Buffer) => void): this;
    on(event: "error", listener: (err: Error) => void): this;
    once(event: "error", listener: (err: Error) => void): this;
    removeListener(event: "peer", listener: (peer: DhtPeer, infoHash: Buffer) => void): this;
    removeListener(event: "error", listener: (err: Error) => void): this;
  }

  export default DHT;
}
