import { AUDIO_FAMILIES, CODEC_PROBES, VIDEO_FAMILIES, type BrowserCaps } from "@hivelive/shared";

type MediaSourceLike = { isTypeSupported(type: string): boolean };

let cached: BrowserCaps | null = null;

/**
 * What this browser can decode: through Media Source Extensions (what hls.js uses), and directly
 * in <video> from MP4/WebM. The server uses this to decide direct play vs remux vs transcode.
 */
export function detectCaps(): BrowserCaps {
  if (cached) return cached;
  const w = window as unknown as { ManagedMediaSource?: MediaSourceLike; MediaSource?: MediaSourceLike };
  // iOS Safari 17.1+ only has ManagedMediaSource.
  const ms = w.MediaSource ?? w.ManagedMediaSource;
  const video = document.createElement("video");
  const families = [...VIDEO_FAMILIES, ...AUDIO_FAMILIES];

  const mse = ms ? families.filter((f) => safe(() => ms.isTypeSupported(CODEC_PROBES[f].mse))) : [];
  const direct = (container: "mp4" | "webm") =>
    families.filter((f) => {
      const probe = CODEC_PROBES[f].direct;
      return probe.container === container && video.canPlayType(`video/${container}; codecs="${probe.codecs}"`) !== "";
    });
  const nativeHls = !ms && video.canPlayType("application/vnd.apple.mpegurl") !== "";

  cached = { mse, mp4: direct("mp4"), webm: direct("webm"), nativeHls };
  return cached;
}

function safe(fn: () => boolean): boolean {
  try {
    return fn();
  } catch {
    return false;
  }
}
