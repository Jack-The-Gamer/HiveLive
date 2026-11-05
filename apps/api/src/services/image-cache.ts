import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { API_PREFIX } from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";

/** Raster formats only: SVG can carry script and would run on our origin if opened directly. */
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const EXT_TYPES = Object.fromEntries(Object.entries(TYPES).map(([t, e]) => [e, t]));
const MAX_BYTES = 10 * 1024 ** 2;

/** The URL a browser should use for a remote provider image (or null). */
export function cachedImageUrl(remote: string | null | undefined): string | null {
  return remote ? `${API_PREFIX}/images?u=${encodeURIComponent(remote)}` : null;
}

/**
 * Fetches provider artwork (posters, backdrops, cast photos) once and serves it from disk afterwards.
 * Browsers never contact TMDB/AniList directly, which keeps viewers' IPs private and makes images
 * work offline once cached (blueprint §12). Only allowlisted provider hosts can be fetched.
 */
export class ImageCache {
  constructor(
    private readonly dir: string,
    private readonly allowedHosts: string[],
  ) {}

  private validate(raw: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new HttpError(400, "BAD_IMAGE_URL", "Not a valid image URL");
    }
    if (!["https:", "http:"].includes(url.protocol) || !this.allowedHosts.includes(url.host)) {
      throw new HttpError(400, "IMAGE_HOST_NOT_ALLOWED", "Images can only come from metadata providers");
    }
    return url;
  }

  async get(raw: string): Promise<{ body: Buffer; contentType: string }> {
    const url = this.validate(raw);
    const key = createHash("sha256").update(url.toString()).digest("hex");

    for (const [ext, contentType] of Object.entries(EXT_TYPES)) {
      const file = join(this.dir, `${key}.${ext}`);
      if (existsSync(file)) return { body: await readFile(file), contentType };
    }

    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "error" });
    } catch {
      throw new HttpError(502, "IMAGE_FETCH_FAILED", "Couldn't fetch the image");
    }
    const contentType = res.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
    const ext = TYPES[contentType];
    if (!res.ok || !ext) throw new HttpError(502, "IMAGE_FETCH_FAILED", "The provider didn't return an image");
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_BYTES) throw new HttpError(502, "IMAGE_TOO_LARGE", "That image is too large");

    await mkdir(this.dir, { recursive: true });
    const tmp = join(this.dir, `${key}.${randomBytes(4).toString("hex")}.tmp`);
    await writeFile(tmp, body);
    await rename(tmp, join(this.dir, `${key}.${ext}`)); // atomic: readers never see half a file
    return { body, contentType };
  }
}
