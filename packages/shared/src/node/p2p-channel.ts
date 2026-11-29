import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { p2pAnnounceSchema, type P2pAnnounce } from "../p2p-index.js";

const ED_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const X_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

/** The key this install signs its listings with. The peer id is a fingerprint of the public key. */
export interface IndexIdentity {
  peerId: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** PKCS8, base64, for the settings row. */
  pkcs8: string;
}

export function createIndexIdentity(): IndexIdentity {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pkcs8 = (privateKey.export({ type: "pkcs8", format: "der" }) as Buffer).toString("base64");
  return { peerId: peerIdOf(publicKey), privateKey, publicKey, pkcs8 };
}

export function identityFromPkcs8(pkcs8: string): IndexIdentity {
  const privateKey = createPrivateKey({ key: Buffer.from(pkcs8, "base64"), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey);
  return { peerId: peerIdOf(publicKey), privateKey, publicKey, pkcs8 };
}

/**
 * One direction of an index exchange. The greeting is signed, then the listing is encrypted to the
 * ephemeral keys from those greetings. A path observer sees the keys, not the titles.
 */
export class IndexChannel {
  private readonly ephPrivate: KeyObject;
  private readonly ephPublic: Buffer;
  private theirStatic: Buffer | null = null;
  private key: Buffer | null = null;

  private constructor(
    private readonly identity: IndexIdentity,
    private readonly role: "dialer" | "listener",
  ) {
    const { publicKey, privateKey } = generateKeyPairSync("x25519");
    this.ephPrivate = privateKey;
    this.ephPublic = rawPublic(publicKey);
  }

  static dialer(identity: IndexIdentity): IndexChannel {
    return new IndexChannel(identity, "dialer");
  }

  static listener(identity: IndexIdentity): IndexChannel {
    return new IndexChannel(identity, "listener");
  }

  /** Static public key, ephemeral public key, and a signature of the ephemeral key. */
  hello(): Buffer {
    const pub = rawPublic(this.identity.publicKey);
    const sig = sign(null, this.ephPublic, this.identity.privateKey);
    return Buffer.concat([pub, this.ephPublic, sig]);
  }

  /** Checks the other side's greeting and derives the key both listings are encrypted with. */
  takeHello(frame: Buffer): void {
    if (frame.length !== 128) throw new Error("A peer's greeting was the wrong size.");
    const theirStatic = frame.subarray(0, 32);
    const theirEph = frame.subarray(32, 64);
    const sig = frame.subarray(64);
    if (!verify(null, theirEph, edPublic(theirStatic), sig)) throw new Error("A peer's greeting wasn't signed by its key.");
    this.theirStatic = Buffer.from(theirStatic);
    const dh = diffieHellman({ privateKey: this.ephPrivate, publicKey: xPublic(theirEph) });
    const mine = rawPublic(this.identity.publicKey);
    const dialerStatic = this.role === "dialer" ? mine : this.theirStatic;
    const dialerEph = this.role === "dialer" ? this.ephPublic : Buffer.from(theirEph);
    const listenerStatic = this.role === "listener" ? mine : this.theirStatic;
    const listenerEph = this.role === "listener" ? this.ephPublic : Buffer.from(theirEph);
    const info = Buffer.concat([Buffer.from("hivelive-people-library-v2"), dialerStatic, dialerEph, listenerStatic, listenerEph]);
    this.key = Buffer.from(hkdfSync("sha256", dh, Buffer.alloc(0), info, 32));
  }

  /** Fingerprint of the key that signed the greeting. */
  remotePeerId(): string {
    if (!this.theirStatic) throw new Error("The exchange hasn't started.");
    return createHash("sha256").update(this.theirStatic).digest("hex").slice(0, 32);
  }

  seal(json: Buffer): Buffer {
    const key = this.ready();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    return Buffer.concat([nonce, cipher.update(json), cipher.final(), cipher.getAuthTag()]);
  }

  open(frame: Buffer): Buffer {
    const key = this.ready();
    if (frame.length < 12 + 16) throw new Error("A peer's listing couldn't be read.");
    const decipher = createDecipheriv("aes-256-gcm", key, frame.subarray(0, 12));
    decipher.setAuthTag(frame.subarray(frame.length - 16));
    return Buffer.concat([decipher.update(frame.subarray(12, frame.length - 16)), decipher.final()]);
  }

  private ready(): Buffer {
    if (!this.key) throw new Error("The exchange hasn't started.");
    return this.key;
  }
}

/** Parses a decrypted listing and requires it to name the key that opened the exchange. */
export function announceFromPeer(json: Buffer, peerId: string): P2pAnnounce {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json.toString("utf8"));
  } catch {
    throw new Error("A peer sent something that wasn't the library index.");
  }
  const result = p2pAnnounceSchema.safeParse(parsed);
  if (!result.success) throw new Error("A peer sent a library listing HiveLive couldn't use.");
  if (result.data.peerId !== peerId) throw new Error("A peer's listing didn't match its key.");
  return result.data;
}

function peerIdOf(publicKey: KeyObject): string {
  return createHash("sha256").update(rawPublic(publicKey)).digest("hex").slice(0, 32);
}

function rawPublic(key: KeyObject): Buffer {
  return (key.export({ type: "spki", format: "der" }) as Buffer).subarray(-32);
}

function edPublic(raw: Buffer): KeyObject {
  return createPublicKey({ key: Buffer.concat([ED_PREFIX, raw]), format: "der", type: "spki" });
}

function xPublic(raw: Buffer): KeyObject {
  return createPublicKey({ key: Buffer.concat([X_PREFIX, raw]), format: "der", type: "spki" });
}
