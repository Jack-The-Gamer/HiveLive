import { LoaderCircle, Maximize, Minimize, Pause, Play, RotateCcw, RotateCw, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PlayerStatus } from "./VideoPlayer";

function clock(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) secs = 0;
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

interface Props {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Absolute file time where the video element's clock starts (HLS sessions started midway). */
  offset: number;
  duration: number | null;
  converting: boolean;
  busy: boolean;
  status: PlayerStatus;
  onSeek: (absoluteSecs: number) => void;
  /** Downloaded parts of the file ([start, end] fractions), while previewing a torrent. */
  downloaded?: Array<[number, number]>;
  badge?: ReactNode;
  overlay?: ReactNode;
  children: ReactNode;
}

/**
 * Custom player controls (blueprint §16): the same on every browser and for direct or converted streams.
 * The seek bar shows buffered ranges and, while converting, how far FFmpeg has got.
 */
export function PlayerControls({ videoRef, offset, duration, converting, busy, status, onSeek, downloaded, badge, overlay, children }: Props) {
  const wrapper = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(true);
  const [time, setTime] = useState(0); // relative to the video element
  const [buffered, setBuffered] = useState<Array<[number, number]>>([]);
  const [seekableEnd, setSeekableEnd] = useState(0);
  const [videoDuration, setVideoDuration] = useState(NaN);
  const [waiting, setWaiting] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [visible, setVisible] = useState(true);
  const [drag, setDrag] = useState<number | null>(null);
  const hideTimer = useRef<number>(undefined);

  // Mirror the <video> element's state.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const sync = () => {
      setPaused(v.paused);
      setTime(v.currentTime);
      setVolume(v.volume);
      setMuted(v.muted);
      setVideoDuration(v.duration);
      setBuffered(Array.from({ length: v.buffered.length }, (_, i) => [v.buffered.start(i), v.buffered.end(i)]));
      setSeekableEnd(v.seekable.length ? v.seekable.end(v.seekable.length - 1) : 0);
    };
    const onWaiting = () => setWaiting(true);
    const onPlaying = () => setWaiting(false);
    const events = ["play", "pause", "timeupdate", "progress", "volumechange", "durationchange", "loadedmetadata", "seeked"];
    events.forEach((e) => v.addEventListener(e, sync));
    v.addEventListener("waiting", onWaiting);
    v.addEventListener("playing", onPlaying);
    v.addEventListener("canplay", onPlaying);
    return () => {
      events.forEach((e) => v.removeEventListener(e, sync));
      v.removeEventListener("waiting", onWaiting);
      v.removeEventListener("playing", onPlaying);
      v.removeEventListener("canplay", onPlaying);
    };
  }, [videoRef]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wrapper.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Keep subtitles above the control bar while it's showing, and back at the bottom once it hides.
  const bar = useRef<HTMLDivElement>(null);
  const raised = visible || paused;
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const place = () => {
      const height = wrapper.current?.clientHeight ?? 0;
      const barHeight = bar.current?.clientHeight ?? 0;
      const bottom = height ? Math.max(50, 100 - ((barHeight + 8) / height) * 100) : 90;
      for (const track of Array.from(v.textTracks)) {
        for (const cue of Array.from(track.cues ?? []) as VTTCue[]) {
          if (raised) {
            cue.snapToLines = false;
            cue.lineAlign = "end";
            cue.line = bottom;
          } else {
            cue.snapToLines = true;
            cue.line = "auto";
          }
        }
      }
    };
    place();
    // Cues arrive asynchronously when a track (re)loads.
    const tracks = Array.from(v.textTracks);
    tracks.forEach((t) => t.addEventListener("cuechange", place));
    v.textTracks.addEventListener("addtrack", place);
    return () => {
      tracks.forEach((t) => t.removeEventListener("cuechange", place));
      v.textTracks.removeEventListener("addtrack", place);
    };
  }, [raised, fullscreen, videoRef]);

  const total = duration ?? (Number.isFinite(videoDuration) ? offset + videoDuration : 0);
  const current = drag ?? offset + time;

  const controls = useRef<HTMLDivElement>(null);
  const seekInput = useRef<HTMLInputElement>(null);
  const poke = useCallback(() => {
    setVisible(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      // Keep them up while someone is using them with the keyboard.
      if (controls.current?.querySelector(":focus-visible")) return;
      if (!videoRef.current?.paused) setVisible(false);
    }, 2500);
  }, [videoRef]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
    poke();
  }, [poke, videoRef]);

  const skip = useCallback((delta: number) => onSeek(Math.max(0, Math.min(total || Infinity, offset + (videoRef.current?.currentTime ?? 0) + delta))), [offset, onSeek, total, videoRef]);

  const toggleFullscreen = useCallback(() => {
    const el = wrapper.current;
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (el?.requestFullscreen) void el.requestFullscreen();
    else video?.webkitEnterFullscreen?.(); // iPhone
  }, [videoRef]);

  const setVol = (value: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = value;
    v.muted = value === 0;
  };

  function onKey(e: React.KeyboardEvent) {
    // Browser shortcuts (Ctrl+F, Alt+←…) aren't ours.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    // A focused button handles its own Space/Enter.
    if (target.tagName === "BUTTON" && (e.key === " " || e.key === "Enter")) return;
    // The volume slider uses its own arrows; on the seek bar they skip 10 s like everywhere else in the player.
    if (target.tagName === "INPUT" && target !== seekInput.current && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return;
    const v = videoRef.current;
    if (!v) return;
    const actions: Record<string, () => void> = {
      " ": togglePlay,
      k: togglePlay,
      ArrowLeft: () => skip(-10),
      j: () => skip(-10),
      ArrowRight: () => skip(10),
      l: () => skip(10),
      f: toggleFullscreen,
      m: () => (v.muted = !v.muted),
      ArrowUp: () => setVol(Math.min(1, v.volume + 0.1)),
      ArrowDown: () => setVol(Math.max(0, v.volume - 0.1)),
    };
    const action = actions[e.key];
    if (action) {
      e.preventDefault();
      action();
      poke();
    }
  }

  const pct = (secs: number) => (total ? `${Math.max(0, Math.min(100, (secs / total) * 100))}%` : "0%");
  const commitDrag = () => {
    if (drag !== null) onSeek(drag);
    setDrag(null);
  };

  return (
    <div
      ref={wrapper}
      tabIndex={0}
      onKeyDown={onKey}
      onMouseMove={poke}
      onTouchStart={poke}
      onFocus={poke}
      aria-keyshortcuts="Space K J L ArrowLeft ArrowRight ArrowUp ArrowDown M F"
      className={`group relative overflow-hidden bg-black select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-inset ${fullscreen ? "h-screen w-screen" : "aspect-video w-full rounded-xl"} ${visible || paused ? "" : "cursor-none"}`}
      aria-label="Video player"
    >
      {/* Clicking the picture toggles play; double-click toggles fullscreen. */}
      <div className="absolute inset-0" onClick={togglePlay} onDoubleClick={toggleFullscreen}>
        {children}
      </div>

      {overlay && <div className="absolute right-3 bottom-20 z-10 sm:right-5">{overlay}</div>}

      {(busy || waiting) && (
        <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <LoaderCircle className="size-12 animate-spin text-white/80" aria-hidden="true" />
          <span className="sr-only">Loading</span>
        </div>
      )}
      {paused && !busy && !waiting && (
        <button
          type="button"
          onClick={togglePlay}
          className="absolute top-1/2 left-1/2 flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white hover:bg-amber-400 hover:text-zinc-950"
          aria-label="Play"
        >
          <Play className="ml-1 size-7 fill-current" />
        </button>
      )}

      <div
        ref={controls}
        className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-3 pt-10 pb-2 transition-opacity duration-300 sm:px-4 ${visible || paused ? "opacity-100" : "pointer-events-none opacity-0"}`}
      >
        <div ref={bar} className="pointer-events-none absolute inset-x-0 bottom-0 h-16" aria-hidden="true" />
        {/* Seek bar (the range input is invisible on top, so the ring goes on the bar) */}
        <div className="relative h-4 rounded has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-amber-400">
          <div className="absolute inset-x-0 top-1.5 h-1 rounded-full bg-white/20">
            {/* Downloaded from peers: roughly where in time, assuming an even bitrate. */}
            {downloaded?.map(([s, e]) => (
              <div
                key={`dl-${s}`}
                className="absolute inset-y-0 bg-sky-300/25"
                style={{ left: `${s * 100}%`, width: `${Math.max(0.3, (e - s) * 100)}%` }}
              />
            ))}
            {converting && (
              <div
                className="absolute inset-y-0 rounded-full bg-white/15"
                style={{ left: pct(offset), width: `calc(${pct(offset + seekableEnd)} - ${pct(offset)})` }}
                title="Converted so far"
              />
            )}
            {buffered.map(([s, e]) => (
              <div
                key={`${s}-${e}`}
                className="absolute inset-y-0 rounded-full bg-white/35"
                style={{ left: pct(offset + s), width: `calc(${pct(offset + e)} - ${pct(offset + s)})` }}
              />
            ))}
            <div className="absolute inset-y-0 left-0 rounded-full bg-amber-400" style={{ width: pct(current) }} />
          </div>
          <input
            ref={seekInput}
            type="range"
            min={0}
            max={Math.max(total, 1)}
            step={1}
            value={Math.min(current, Math.max(total, 1))}
            onChange={(e) => setDrag(Number(e.target.value))}
            onPointerUp={commitDrag}
            onKeyUp={commitDrag}
            onTouchEnd={commitDrag}
            aria-label="Seek"
            aria-valuetext={`${clock(current)} of ${clock(total)}`}
            className="absolute inset-0 h-4 w-full cursor-pointer opacity-0"
          />
        </div>

        <div className="mt-1 flex items-center gap-1 text-white sm:gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="rounded-md p-1.5 hover:bg-white/10"
            aria-label={paused ? "Play" : "Pause"}
            aria-keyshortcuts="K Space"
            title={`${paused ? "Play" : "Pause"} (K)`}
          >
            {paused ? <Play className="size-5 fill-current" /> : <Pause className="size-5 fill-current" />}
          </button>
          <button
            type="button"
            onClick={() => skip(-10)}
            className="rounded-md p-1.5 hover:bg-white/10"
            aria-label="Back 10 seconds"
            aria-keyshortcuts="J ArrowLeft"
            title="Back 10 seconds (J or ←)"
          >
            <RotateCcw className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => skip(10)}
            className="rounded-md p-1.5 hover:bg-white/10"
            aria-label="Forward 10 seconds"
            aria-keyshortcuts="L ArrowRight"
            title="Forward 10 seconds (L or →)"
          >
            <RotateCw className="size-4" />
          </button>
          <span className="px-1 text-xs tabular-nums text-white/90 sm:text-sm">
            {clock(current)} <span className="text-white/50">/ {clock(total)}</span>
          </span>

          <span className="ml-auto" />
          {badge}
          <span className="hidden rounded bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white/80 sm:inline" title={status.reasons.join("\n")}>
            {status.label}
            {/* The reasons are a hover tooltip; screen readers get them as text. */}
            {status.reasons.length > 0 && <span className="sr-only">: {status.reasons.join(". ")}</span>}
          </span>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                const v = videoRef.current;
                if (v) v.muted = !v.muted;
              }}
              className="rounded-md p-1.5 hover:bg-white/10"
              aria-label={muted ? "Unmute" : "Mute"}
              aria-keyshortcuts="M"
              title={`${muted ? "Unmute" : "Mute"} (M)`}
            >
              {muted || volume === 0 ? <VolumeX className="size-5" /> : <Volume2 className="size-5" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => setVol(Number(e.target.value))}
              aria-label="Volume"
              className="hidden w-20 accent-amber-400 md:block"
            />
          </div>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="rounded-md p-1.5 hover:bg-white/10"
            aria-label={fullscreen ? "Exit full screen" : "Full screen"}
            aria-keyshortcuts="F"
            title={`${fullscreen ? "Exit full screen" : "Full screen"} (F)`}
          >
            {fullscreen ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
          </button>
        </div>
      </div>
    </div>
  );
}
