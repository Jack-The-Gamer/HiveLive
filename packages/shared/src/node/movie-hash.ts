import { open } from "node:fs/promises";

const CHUNK = 64 * 1024;
const MASK = (1n << 64n) - 1n;

/**
 * OpenSubtitles' "moviehash": file size plus the 64-bit little-endian sums of the first and last 64 KB.
 * Lets OpenSubtitles find subtitles made for this exact release, so they're in sync.
 * Returns null for files too small to hash.
 */
export async function movieHash(path: string): Promise<string | null> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    if (size < CHUNK * 2) return null;
    let hash = BigInt(size);
    const buf = Buffer.alloc(CHUNK);
    for (const position of [0, size - CHUNK]) {
      await fh.read(buf, 0, CHUNK, position);
      for (let i = 0; i < CHUNK; i += 8) hash = (hash + buf.readBigUInt64LE(i)) & MASK;
    }
    return hash.toString(16).padStart(16, "0");
  } finally {
    await fh.close();
  }
}
