import type Hls from "hls.js";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import type { BrowserCaps, PlaybackDecision, PlaybackSupport, StreamSessionView, SubtitleTrackView } from "@hivelive/shared";
import { api, ApiError, onBeforeSignOut } from "../../lib/api";
import { detectCaps } from "../../lib/capabilities";
import { PlayerControls } from "./PlayerControls";

type Active = { kind: "direct"; url: string } | { kind: "hls"; session: StreamSessionView };

/** Something to play: a library file or a preview (a torrent that's still downloading). */
export interface PlayableSource {
  /** Changes when it's a different video, which restarts the player. */
  key: string;
  directUrl: string;
  decision: PlaybackDecision | null;
  support: PlaybackSupport;
  durationSecs: number | null;
  createSession: (caps: BrowserCaps, opts: { startSecs: number; audioIndex: number | null }) => Promise<StreamSessionView>;
  /** URL of a subtitle track as WebVTT, shifted by offsetMs; null when the source has no subtitles. */
  subtitleUrl: ((trackId: string, offsetMs: number) => string) | null;
  /** Data arrives slowly (a torrent): give the converter much longer to produce the first segment. */
  slow?: boolean;
  /** Where to start (seconds), e.g. a saved resume position. */
  startAt?: number;
}

/** Reported every ~10 s while playing, on pause, at the end, and when the player closes. */
export interface PlaybackProgress {
  positionSecs: number;
  durationSecs: number | undefined;
  ended: boolean;
}

export interface PlayerStatus {
  /** What's happening, for the badge: "Direct play", "Converting audio", ... */
  label: string;
  reasons: string[];
}

export interface VideoPlayerHandle {
  /** Absolute position in the file, in seconds. */
  currentTime(): number;
  /** Jump to an absolute position (restarting a conversion there if needed). */
  seek(absoluteSecs: number): void;
}

interface Props {
  source: PlayableSource;
  subtitle: SubtitleTrackView | null;
  subtitleOffsetMs: number;
  /** null = the file's default audio track. */
  audioIndex: number | null;
  onError: (message: string | null) => void;
  /** Parts of the file already downloaded, as [start, end] fractions, shaded on the seek bar. */
  downloaded?: Array<[number, number]>;
  /** Extra badge in the control bar (e.g. buffer health while previewing). */
  badge?: ReactNode;
  onProgress?: (p: PlaybackProgress) => void;
  /** Shown over the picture, e.g. "Up next". Inside the player, so it stays visible in full screen. */
  overlay?: ReactNode;
}

function statusOf(active: Active | null, decision: PlaybackDecision | null): PlayerStatus {
  if (!active) return { label: "Loading…", reasons: [] };
  if (active.kind === "direct") return { label: "Direct play", reasons: decision?.reasons ?? [] };
  const { session } = active;
  const convertsAudio = session.reasons.some((r) => /audio/i.test(r) && /AAC/.test(r));
  const label = session.mode === "transcode" ? "Converting video" : convertsAudio ? "Converting audio" : "Repackaging";
  return { label, reasons: session.encoder ? [...session.reasons, `Encoder: ${session.encoder}`] : session.reasons };
}

/**
 * Plays a video: directly when the browser can, otherwise through an FFmpeg HLS session (blueprint §8).
 * Time and seeking are always absolute in the file, even when a session started midway.
 */
export const VideoPlayer = forwardRef<VideoPlayerHandle, Props>(function VideoPlayer(
  { source, subtitle, subtitleOffsetMs, audioIndex, onError, downloaded, badge, onProgress, overlay },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const sessionRef = useRef<string | null>(null);
  /** Counts loads; a load that finishes after a newer one started (quick seeks) is dropped. */
  const loadSeq = useRef(0);
  // The latest source, for callbacks that outlive a render (its key decides when to restart).
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const [active, setActive] = useState<Active | null>(null);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  /** Before the first load we want to start playing; after that, restarts keep play/pause as it was. */
  const started = useRef(false);
  const canConvert = source.support.conversionAvailable;

  const absoluteTime = useCallback(() => offset + (videoRef.current?.currentTime ?? 0), [offset]);

  const stopSession = useCallback(() => {
    hlsRef.current?.destroy();
    hlsRef.current = null;
    if (sessionRef.current) api.streams.stop(sessionRef.current);
    sessionRef.current = null;
  }, []);

  /** Switches to direct play or a conversion, resuming at `at` seconds (absolute) and keeping play/pause state. */
  const load = useCallback(
    async (mode: "direct" | "hls", at: number, wantAudio: number | null) => {
      const video = videoRef.current;
      const src = sourceRef.current;
      if (!video) return;
      const seq = ++loadSeq.current;
      const stale = () => seq !== loadSeq.current;
      const wasPlaying = !started.current || !video.paused;
      started.current = true;
      setBusy(true);
      onError(null);
      stopSession();
      try {
        if (mode === "direct") {
          video.src = src.directUrl;
          setOffset(0);
          setActive({ kind: "direct", url: video.src });
          video.currentTime = at;
        } else {
          const create = () => src.createSession(detectCaps(), { startSecs: at, audioIndex: wantAudio });
          // An older request that reached the server later took over: ask once more, which replaces it.
          const session = await create().catch((err: unknown) => {
            if (err instanceof ApiError && err.code === "STREAM_REPLACED" && !stale()) return create();
            throw err;
          });
          if (stale()) return void api.streams.stop(session.id);
          sessionRef.current = session.id;
          setOffset(session.startSecs);
          setActive({ kind: "hls", session });
          const { default: HlsLib } = await import("hls.js"); // only downloaded when a file needs converting
          if (stale()) return;
          if (HlsLib.isSupported()) {
            // The playlist appears once FFmpeg has written its first segment; from a torrent that can take a while.
            const firstByteMs = src.slow ? 130_000 : 40_000;
            const hls = new HlsLib({
              startPosition: 0,
              maxBufferLength: 30,
              backBufferLength: 60,
              manifestLoadPolicy: {
                default: {
                  maxTimeToFirstByteMs: firstByteMs,
                  maxLoadTimeMs: firstByteMs + 10_000,
                  timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
                  errorRetry: { maxNumRetry: 2, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
                },
              },
            });
            hlsRef.current = hls;
            hls.on(HlsLib.Events.ERROR, (_e, data) => {
              if (!data.fatal) return;
              // A paused session may have been stopped for being idle: start again from here.
              if (data.type === HlsLib.ErrorTypes.NETWORK_ERROR) void load("hls", session.startSecs + video.currentTime, wantAudio);
              else onError("Playback of the converted stream failed.");
            });
            hls.loadSource(session.playlistUrl);
            hls.attachMedia(video);
          } else {
            video.src = session.playlistUrl; // Safari: native HLS
          }
        }
        if (wasPlaying) await video.play().catch(() => {});
      } catch (err) {
        // A newer load replaced this one (the server answers STREAM_REPLACED): not an error.
        if (!stale()) onError(err instanceof Error ? err.message : "Couldn't start playback");
      } finally {
        if (!stale()) setBusy(false);
      }
    },
    [onError, stopSession],
  );

  // Initial source: what the server decided for this browser.
  useEffect(() => {
    started.current = false;
    const d = sourceRef.current.decision;
    const at = sourceRef.current.startAt ?? 0;
    if (d && d.mode !== "direct" && sourceRef.current.support.conversionAvailable) void load("hls", at, null);
    else void load("direct", at, null);
    return () => {
      loadSeq.current++; // a load still in flight mustn't attach after this
      stopSession();
    };
  }, [source.key]);

  // Switching audio track: back to direct play for the default track if that's how we started, otherwise a session.
  const firstAudio = useRef(true);
  useEffect(() => {
    if (firstAudio.current) {
      firstAudio.current = false;
      return;
    }
    const at = absoluteTime();
    const backToDirect = audioIndex === null && sourceRef.current.decision?.mode === "direct";
    void load(backToDirect ? "direct" : "hls", at, audioIndex);
  }, [audioIndex]);

  /** Seeking: within what's loaded/converted it's instant; beyond it, the session restarts there. */
  const seek = useCallback(
    (target: number) => {
      const video = videoRef.current;
      if (!video || !active) return;
      if (active.kind === "direct") {
        video.currentTime = target;
        return;
      }
      const rel = target - offset;
      const seekable = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0;
      if (rel >= 0 && rel <= seekable) video.currentTime = rel;
      else void load("hls", target, audioIndex);
    },
    [audioIndex, load, offset, active],
  );

  useImperativeHandle(ref, () => ({ currentTime: absoluteTime, seek }), [absoluteTime, seek]);

  // Progress reports, for resume and watched state. Refs keep the listeners stable across renders.
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    let lastReport = Date.now();
    const report = (ended = false) => {
      const cb = onProgressRef.current;
      const position = offsetRef.current + v.currentTime;
      if (!cb || !(position > 0)) return;
      const duration = sourceRef.current.durationSecs ?? (Number.isFinite(v.duration) ? offsetRef.current + v.duration : undefined);
      lastReport = Date.now();
      cb({ positionSecs: ended && duration ? duration : position, durationSecs: duration, ended });
    };
    const onTime = () => {
      if (!v.paused && Date.now() - lastReport >= 10_000) report();
    };
    const onPause = () => report();
    const onEnded = () => report(true);
    const onHide = () => report();
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("pause", onPause);
    v.addEventListener("ended", onEnded);
    window.addEventListener("pagehide", onHide);
    const offSignOut = onBeforeSignOut(() => report());
    return () => {
      offSignOut();
      report(); // leaving the player
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("ended", onEnded);
      window.removeEventListener("pagehide", onHide);
    };
  }, [source.key]);

  // Direct play failed (unexpected codec, corrupt header...): fall back to converting.
  const onVideoError = () => {
    if (active?.kind === "direct" && canConvert) {
      onError(null);
      void load("hls", absoluteTime(), audioIndex);
    } else if (active?.kind === "direct") {
      onError(source.support.conversionUnavailableReason ?? "This file couldn't be played in this browser.");
    }
  };

  const status = statusOf(active, source.decision);
  // Subtitle cues are in file time; the video element's clock starts at the session's start.
  const trackOffset = subtitleOffsetMs - Math.round(offset * 1000);

  return (
    <PlayerControls
      videoRef={videoRef}
      offset={offset}
      duration={source.durationSecs}
      converting={active?.kind === "hls"}
      busy={busy}
      status={status}
      onSeek={seek}
      downloaded={downloaded}
      badge={badge}
      overlay={overlay}
    >
      <video
        ref={videoRef}
        playsInline
        preload="metadata"
        className="h-full w-full bg-black"
        onError={onVideoError}
      >
        {subtitle && source.subtitleUrl && (
          <track
            key={`${subtitle.id}:${trackOffset}`}
            kind="subtitles"
            srcLang={subtitle.language === "und" ? undefined : subtitle.language}
            label={subtitle.label}
            src={source.subtitleUrl(subtitle.id, trackOffset)}
            default
            onLoad={(e) => (e.currentTarget.track.mode = "showing")}
          />
        )}
      </video>
    </PlayerControls>
  );
});
