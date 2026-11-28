import type { PrismaClient } from "@prisma/client";

/** The built-in client's saved state (matches SavedTorrent in @hivelive/torrent-clients). */
export interface StoredTorrent {
  infoHash: string;
  source: string | Uint8Array;
  torrentFile: Uint8Array | null;
  name: string;
  path: string;
  sizeBytes: number;
  progress: number;
  bitfield: Uint8Array | null;
  paused: boolean;
  uploadedBytes: number;
  tags: string[];
}

interface Secrets {
  encrypt(plain: string): string;
  decrypt(sealed: string): string;
}

/** Torrent files are stored as "torrent:<base64>" before encrypting; magnets as they are. */
const FILE_PREFIX = "torrent:";
const sealSource = (secrets: Secrets, source: string | Uint8Array) =>
  secrets.encrypt(typeof source === "string" ? source : FILE_PREFIX + Buffer.from(source).toString("base64"));
const openSource = (secrets: Secrets, sealed: string): string | Uint8Array => {
  const plain = secrets.decrypt(sealed);
  return plain.startsWith(FILE_PREFIX) ? new Uint8Array(Buffer.from(plain.slice(FILE_PREFIX.length), "base64")) : plain;
};

/**
 * The built-in download client's TorrentStore, in the BuiltinTorrent table. Sources and torrent files are
 * encrypted with the master key: magnets and .torrent files from private trackers carry passkeys.
 */
export function prismaTorrentStore(prisma: PrismaClient, secrets: Secrets) {
  return {
    async all(): Promise<StoredTorrent[]> {
      const rows = await prisma.builtinTorrent.findMany({ orderBy: { addedAt: "asc" } });
      return rows.map((r) => ({
        infoHash: r.infoHash,
        source: openSource(secrets, r.sourceEnc),
        torrentFile: r.torrentFileEnc ? (openSource(secrets, r.torrentFileEnc) as Uint8Array) : null,
        name: r.name,
        path: r.path,
        sizeBytes: Number(r.sizeBytes),
        progress: r.progress,
        bitfield: r.bitfield ? new Uint8Array(r.bitfield) : null,
        paused: r.paused,
        uploadedBytes: Number(r.uploadedBytes),
        tags: r.tags,
      }));
    },

    async save(t: StoredTorrent): Promise<void> {
      const data = {
        sourceEnc: sealSource(secrets, t.source),
        torrentFileEnc: t.torrentFile ? sealSource(secrets, t.torrentFile) : null,
        name: t.name,
        path: t.path,
        sizeBytes: BigInt(Math.round(t.sizeBytes)),
        progress: t.progress,
        bitfield: t.bitfield ? Buffer.from(t.bitfield) : null,
        paused: t.paused,
        uploadedBytes: BigInt(Math.round(t.uploadedBytes)),
        tags: t.tags,
      };
      await prisma.builtinTorrent.upsert({ where: { infoHash: t.infoHash }, create: { infoHash: t.infoHash, ...data }, update: data });
    },

    async remove(infoHash: string): Promise<void> {
      await prisma.builtinTorrent.deleteMany({ where: { infoHash } });
    },
  };
}
