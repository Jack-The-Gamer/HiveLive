import { ArrowLeft, AudioLines, Check, Film, LibraryBig, LoaderCircle, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { PreviewStats, PreviewView } from "@hivelive/shared";
import { UpNext } from "../components/player/UpNext";
import { VideoPlayer, type PlayableSource, type PlaybackProgress } from "../components/player/VideoPlayer";
import { FormAlert } from "../components/ui";
import { usePreview, usePreviewActions } from "../hooks/usePreview";
import { api } from "../lib/api";
import { openNextEpisode } from "../lib/play-next";
import { formatBytes, formatSpeed } from "../lib/format";
import { usePageTitle } from "../hooks/usePageTitle";

const pendingStops = new Map<string, number>();

/**
 * Stops the preview when the page goes away. Delayed a moment so React's dev double-mount (StrictMode)
 * doesn't end it; closing the tab stops it at once.
 */
function useStopOnLeave(id: string) {
  useEffect(() => {
    window.clearTimeout(pendingStops.get(id));
    const stopNow = () => api.previews.stop(id);
    window.addEventListener("pagehide", stopNow);
    return () => {
      window.removeEventListener("pagehide", stopNow);
      pendingStops.set(id, window.setTimeout(stopNow, 500));
    };
  }, [id]);
}

const pct = (n: number) => `${Math.floor(n * 100)}%`;

/** "Streaming · 12% · 3.2 MB/s" in the control bar (blueprint §16: buffering ahead). */
function BufferHealthBadge({ stats }: { stats: PreviewStats | null }) {
  if (!stats) return null;
  const label = stats.done ? "Downloaded" : `Streaming · ${pct(stats.progress)}${stats.downloadSpeed ? ` · ${formatSpeed(stats.downloadSpeed)}` : ""}`;
  return (
    <span
      className="hidden items-center gap-1.5 rounded bg-sky-400/15 px-2 py-0.5 text-[11px] font-medium text-sky-200 sm:inline-flex"
      title={`Downloading from ${stats.peers} peer${stats.peers === 1 ? "" : "s"} while you watch. Jumping far ahead may pause briefly while that part downloads.`}
    >
      {!stats.done && <span className="size-1.5 animate-pulse rounded-full bg-sky-300" aria-hidden="true" />}
      {label}
    </span>
  );
}

function StatsLine({ stats }: { stats: PreviewStats | null }) {
  if (!stats) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400 tabular-nums">
      <span>
        {formatBytes(stats.downloadedBytes)} of {formatBytes(stats.sizeBytes)} ({pct(stats.progress)})
      </span>
      <span className="inline-flex items-center gap-1">
        <Users className="size-3.5" aria-hidden="true" /> {stats.peers} peer{stats.peers === 1 ? "" : "s"}
      </span>
      <span>↓ {formatSpeed(stats.downloadSpeed)}</span>
      <span>↑ {formatSpeed(stats.uploadSpeed)}</span>
    </p>
  );
}

/** Black 16:9 placeholder while connecting/buffering. */
function Waiting({ view }: { view: PreviewView }) {
  const message = view.state === "connecting" ? "Finding peers and the torrent's file list…" : "Buffering the start of the video…";
  return (
    <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-xl bg-black text-center">
      <LoaderCircle className="size-10 animate-spin text-white/70" aria-hidden="true" />
      <p className="text-sm text-zinc-300" role="status">
        {message}
      </p>
      {view.stats && view.stats.peers > 0 && (
        <p className="text-xs text-zinc-500 tabular-nums">
          {view.stats.peers} peer{view.stats.peers === 1 ? "" : "s"} · {formatSpeed(view.stats.downloadSpeed)}
        </p>
      )}
    </div>
  );
}

function Preview({ view }: { view: PreviewView }) {
  const { selectFile, keep } = usePreviewActions(view.id);
  const [error, setError] = useState<string | null>(null);
  const [audioIndex, setAudioIndex] = useState<number | null>(null);
  const [ended, setEnded] = useState(false);
  const [checkingNext, setCheckingNext] = useState(false);
  const [nextNote, setNextNote] = useState<string | null>(null);
  const playingNext = useRef(false);
  const navigate = useNavigate();
  const onError = useCallback((m: string | null) => setError(m), []);
  const onProgress = useCallback((p: PlaybackProgress) => setEnded(p.ended), []);
  const playNext = useCallback(
    (option: Parameters<typeof openNextEpisode>[1]) => {
      const options = view.next?.options ?? [];
      if (playingNext.current) return;
      playingNext.current = true;
      setCheckingNext(Boolean(option.stream));
      setNextNote(null);
      void openNextEpisode(options, option, navigate)
        .then((started) => {
          if (started) return;
          playingNext.current = false;
          setCheckingNext(false);
          setNextNote("Nobody is sharing a release of this episode right now.");
        })
        .catch((err: unknown) => {
          playingNext.current = false;
          setCheckingNext(false);
          setEnded(false);
          setError(err instanceof Error ? err.message : "Couldn't start the next episode.");
        });
    },
    [view.next, navigate],
  );
  const playback = view.playback;
  const file = view.files.find((f) => f.index === view.fileIndex) ?? null;

  const source = useMemo<PlayableSource | null>(
    () =>
      playback && view.directUrl
        ? {
            key: `${view.id}:${view.fileIndex}`,
            directUrl: view.directUrl,
            decision: playback.decision,
            support: playback.support,
            durationSecs: playback.media?.durationSecs ?? null,
            createSession: (caps, opts) => api.previews.createSession(view.id, caps, opts),
            subtitleUrl: null,
            slow: true,
          }
        : null,
    // A new object every poll would be harmless (the player restarts only when the key changes), but keep it stable.
    [view.id, view.fileIndex, view.directUrl, JSON.stringify(playback)],
  );

  useEffect(() => setAudioIndex(null), [view.fileIndex]);
  const audioTracks = playback?.media?.audioTracks ?? [];
  const defaultAudio = audioTracks.find((a) => a.isDefault)?.index ?? null;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <Link to="/search" className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-100">
        <ArrowLeft className="size-4" aria-hidden="true" /> Search
      </Link>

      {view.state === "failed" ? (
        <FormAlert>{view.error ?? "Streaming this torrent failed."}</FormAlert>
      ) : source ? (
        <VideoPlayer
          source={source}
          subtitle={null}
          subtitleOffsetMs={0}
          audioIndex={audioIndex}
          onError={onError}
          onProgress={onProgress}
          downloaded={view.stats?.done ? undefined : view.stats?.ranges}
          badge={<BufferHealthBadge stats={view.stats} />}
          overlay={
            ended && view.next && view.next.options.length > 0 ? (
              <UpNext next={view.next} onPlay={playNext} busy={checkingNext} note={nextNote} />
            ) : null
          }
        />
      ) : (
        <Waiting view={view} />
      )}
      {error && <FormAlert>{error}</FormAlert>}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 text-sm">
        {view.files.length > 1 && (
          <label className="flex min-w-0 items-center gap-2 text-zinc-300">
            <Film className="size-4 shrink-0 text-zinc-500" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Video</span>
            <select
              value={view.fileIndex ?? ""}
              onChange={(e) => selectFile.mutate(Number(e.target.value))}
              disabled={selectFile.isPending || view.state === "connecting"}
              className="max-w-72 min-w-0 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-200"
            >
              {view.files.map((f) => (
                <option key={f.index} value={f.index}>
                  {f.name.split("/").at(-1)} ({formatBytes(f.sizeBytes)})
                </option>
              ))}
            </select>
          </label>
        )}

        {audioTracks.length > 1 && (
          <label className="flex items-center gap-2 text-zinc-300">
            <AudioLines className="size-4 text-zinc-500" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Audio</span>
            <select
              value={audioIndex ?? defaultAudio ?? ""}
              onChange={(e) => setAudioIndex(Number(e.target.value) === defaultAudio ? null : Number(e.target.value))}
              disabled={!playback?.support.conversionAvailable}
              className="max-w-64 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-200 disabled:opacity-50"
            >
              {audioTracks.map((a) => (
                <option key={a.index} value={a.index}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="ml-auto flex flex-col items-end">
          {view.downloadId ? (
            <Link to="/downloads" className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium text-emerald-300 hover:bg-zinc-800">
              <Check className="size-4" aria-hidden="true" /> Added: see Downloads
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => keep.mutate()}
              disabled={keep.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60"
              title="Download it properly with your download client, so it ends up in the Library"
            >
              {keep.isPending ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <LibraryBig className="size-4" aria-hidden="true" />}
              Add to library
            </button>
          )}
          {keep.error && (
            <p role="alert" className="mt-1 max-w-72 text-right text-xs text-red-400">
              {keep.error.message}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-1">
        <h1 className="text-lg font-semibold break-words">{view.title}</h1>
        {file && <p className="text-xs break-all text-zinc-500">{file.name}</p>}
        <StatsLine stats={view.stats} />
        <p className="text-xs text-zinc-500">
          Streaming straight from the swarm. Nothing is kept after you leave unless you add it to the library; subtitles are available once
          it's there.
        </p>
      </div>
    </div>
  );
}

/** Watching a search result while it downloads (blueprint §8.1). */
export function PreviewPage() {
  const { id = "" } = useParams();
  const { data, error } = usePreview(id);
  usePageTitle(data?.title ?? "Preview");
  useStopOnLeave(id);
  if (error) {
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <FormAlert>{error.message}</FormAlert>
        <Link to="/search" className="text-sm font-medium text-amber-300 hover:underline">
          Back to Search
        </Link>
      </div>
    );
  }
  if (!data) return <p className="text-sm text-zinc-500">Loading…</p>;
  return <Preview key={data.id} view={data} />;
}
