import type Hls from "hls.js";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { PlaybackInfo, StreamSessionView, SubtitleTrackView } from "@hivelive/shared";
import { api } from "../../lib/api";
import { detectCaps } from "../../lib/capabilities";
import { PlayerControls } from "./PlayerControls";

type Source = { kind: "direct"; url: string } | { kind: "hls"; session: StreamSessionView };

export interface PlayerStatus {
  /** What's happening, for the badge: "Direct play", "Converting audio", ... */
  label: string;
  reasons: string[];
}

export interface VideoPlayerHandle {
  /** Absolute position in the file, in seconds. */
  currentTime(): number;
}

interface Props {
  info: PlaybackInfo;
  subtitle: SubtitleTrackView | null;
  subtitleOffsetMs: number;
  /** null = the file's default audio track. */
  audioIndex: number | null;
  onError: (message: string | null) => void;
}

function statusOf(source: Source | null, info: PlaybackInfo): PlayerStatus {
  if (!source) return { label: "Loading…", reasons: [] };
  if (source.kind === "direct") return { label: "Direct play", reasons: info.decision?.reasons ?? [] };
  const { session } = source;
  const convertsAudio = session.reasons.some((r) => /audio/i.test(r) && /AAC/.test(r));
  const label = session.mode === "transcode" ? "Converting video" : convertsAudio ? "Converting audio" : "Repackaging";
  return { label, reasons: session.reasons };
}

/**
 * Plays a library file: directly when the browser can, otherwise through an FFmpeg HLS session
 * (blueprint §8). Time and seeking are always absolute in the file, even when a session started midway.
 */
export const VideoPlayer = forwardRef<VideoPlayerHandle, Props>(function VideoPlayer(
  { info, subtitle, subtitleOffsetMs, audioIndex, onError },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const sessionRef = useRef<string | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  /** Before the first load we want to start playing; after that, restarts keep play/pause as it was. */
  const started = useRef(false);
  const fileId = info.file.id;
  const canConvert = info.support.conversionAvailable;

  const absoluteTime = useCallback(() => offset + (videoRef.current?.currentTime ?? 0), [offset]);
  useImperativeHandle(ref, () => ({ currentTime: absoluteTime }), [absoluteTime]);

  const stopSession = useCallback(() => {
    hlsRef.current?.destroy();
    hlsRef.current = null;
    if (sessionRef.current) api.streams.stop(sessionRef.current);
    sessionRef.current = null;
  }, []);

  /** Switches to a source, resuming at `at` seconds (absolute) and keeping play/pause state. */
  const load = useCallback(
    async (mode: "direct" | "hls", at: number, wantAudio: number | null) => {
      const video = videoRef.current;
      if (!video) return;
      const wasPlaying = !started.current || !video.paused;
      started.current = true;
      setBusy(true);
      onError(null);
      stopSession();
      try {
        if (mode === "direct") {
          video.src = api.streamUrl(fileId);
          setOffset(0);
          setSource({ kind: "direct", url: video.src });
          video.currentTime = at;
        } else {
          const session = await api.streams.create(fileId, detectCaps(), { startSecs: at, audioIndex: wantAudio });
          sessionRef.current = session.id;
          setOffset(session.startSecs);
          setSource({ kind: "hls", session });
          const { default: HlsLib } = await import("hls.js"); // only downloaded when a file needs converting
          if (HlsLib.isSupported()) {
            const hls = new HlsLib({ startPosition: 0, maxBufferLength: 30, backBufferLength: 60 });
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
        onError(err instanceof Error ? err.message : "Couldn't start playback");
      } finally {
        setBusy(false);
      }
    },
    [fileId, onError, stopSession],
  );

  // Initial source: what the server decided for this browser.
  useEffect(() => {
    const d = info.decision;
    if (d && d.mode !== "direct" && canConvert) void load("hls", 0, null);
    else void load("direct", 0, null);
    return stopSession;
  }, [fileId]);

  // Switching audio track: back to direct play for the default track if that's how we started, otherwise a session.
  const firstAudio = useRef(true);
  useEffect(() => {
    if (firstAudio.current) {
      firstAudio.current = false;
      return;
    }
    const at = absoluteTime();
    const backToDirect = audioIndex === null && info.decision?.mode === "direct";
    void load(backToDirect ? "direct" : "hls", at, audioIndex);
  }, [audioIndex]);

  /** Seeking: within what's loaded/converted it's instant; beyond it, the session restarts there. */
  const seek = useCallback(
    (target: number) => {
      const video = videoRef.current;
      if (!video || !source) return;
      if (source.kind === "direct") {
        video.currentTime = target;
        return;
      }
      const rel = target - offset;
      const seekable = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0;
      if (rel >= 0 && rel <= seekable) video.currentTime = rel;
      else void load("hls", target, audioIndex);
    },
    [audioIndex, load, offset, source],
  );

  // Direct play failed (unexpected codec, corrupt header...): fall back to converting.
  const onVideoError = () => {
    if (source?.kind === "direct" && canConvert) {
      onError(null);
      void load("hls", absoluteTime(), audioIndex);
    } else if (source?.kind === "direct") {
      onError(info.support.conversionUnavailableReason ?? "This file couldn't be played in this browser.");
    }
  };

  const status = statusOf(source, info);
  // Subtitle cues are in file time; the video element's clock starts at the session's start.
  const trackOffset = subtitleOffsetMs - Math.round(offset * 1000);

  return (
    <PlayerControls
      videoRef={videoRef}
      offset={offset}
      duration={info.media?.durationSecs ?? null}
      converting={source?.kind === "hls"}
      busy={busy}
      status={status}
      onSeek={seek}
    >
      <video
        ref={videoRef}
        playsInline
        preload="metadata"
        className="h-full w-full bg-black"
        onError={onVideoError}
      >
        {subtitle && (
          <track
            key={`${subtitle.id}:${trackOffset}`}
            kind="subtitles"
            srcLang={subtitle.language === "und" ? undefined : subtitle.language}
            label={subtitle.label}
            src={api.subtitleUrl(fileId, subtitle.id, trackOffset)}
            default
            onLoad={(e) => (e.currentTarget.track.mode = "showing")}
          />
        )}
      </video>
    </PlayerControls>
  );
});
