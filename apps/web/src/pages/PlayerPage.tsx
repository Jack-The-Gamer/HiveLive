import { ArrowLeft, AudioLines, Captions, Minus, Plus, RotateCcw, Search } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { isResumable, type PlaybackInfo, type SubtitleTrackView } from "@hivelive/shared";
import { FindSubtitlesDialog } from "../components/player/FindSubtitlesDialog";
import { UpNext } from "../components/player/UpNext";
import { VideoPlayer, type PlayableSource, type PlaybackProgress, type VideoPlayerHandle } from "../components/player/VideoPlayer";
import { FormAlert } from "../components/ui";
import { usePlayback } from "../hooks/useLibrary";
import { api } from "../lib/api";
import { openNextEpisode } from "../lib/play-next";
import { usePageTitle } from "../hooks/usePageTitle";

const pad = (n: number) => String(n).padStart(2, "0");

function clock(secs: number) {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
const OFFSET_STEP_MS = 250;
const LANG_KEY = "hl.subtitleLanguage";

/** The last subtitle language picked, remembered per browser ("off" to remember no subtitles). */
function rememberedLanguage(): string | null {
  try {
    return localStorage.getItem(LANG_KEY);
  } catch {
    return null;
  }
}
function rememberLanguage(lang: string) {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* private mode etc. */
  }
}

function initialTrack(info: PlaybackInfo): string | null {
  const wanted = rememberedLanguage() ?? info.preferredLanguages[0] ?? null;
  if (wanted === "off") return null;
  const match = info.subtitles.find((t) => t.language === wanted && !t.forced) ?? info.subtitles.find((t) => t.language === wanted);
  return match?.id ?? null;
}

const SOURCE_LABEL: Record<SubtitleTrackView["source"], string> = {
  local: "",
  embedded: " · In file",
  opensubtitles: " · OpenSubtitles",
  manual: "",
};

function Player({ info, fromStart }: { info: PlaybackInfo; fromStart: boolean }) {
  const { item, episode, file } = info;
  const player = useRef<VideoPlayerHandle>(null);
  const [trackId, setTrackId] = useState<string | null>(() => initialTrack(info));
  const [offsetMs, setOffsetMs] = useState(0);
  const [audioIndex, setAudioIndex] = useState<number | null>(null);
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const track = info.subtitles.find((t) => t.id === trackId) ?? null;
  const audioTracks = info.media?.audioTracks ?? [];
  const onError = useCallback((m: string | null) => setError(m), []);
  const navigate = useNavigate();
  // Picked once: later saves shouldn't move the start point.
  const [resumedAt, setResumedAt] = useState(() => (!fromStart && isResumable(info.resume) ? info.resume!.positionSecs : 0));
  const [ended, setEnded] = useState(false);
  const [checkingNext, setCheckingNext] = useState(false);
  const [nextNote, setNextNote] = useState<string | null>(null);
  const onProgress = useCallback(
    (p: PlaybackProgress) => {
      void api.watch.saveProgress(file.id, { positionSecs: p.positionSecs, durationSecs: p.durationSecs });
      setEnded(p.ended);
    },
    [file.id],
  );
  const playingNext = useRef(false);
  const playNext = useCallback(
    (option: Parameters<typeof openNextEpisode>[1]) => {
      const options = info.next?.options ?? [];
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
    [info.next, navigate],
  );
  const source = useMemo<PlayableSource>(
    () => ({
      key: file.id,
      directUrl: api.streamUrl(file.id),
      decision: info.decision,
      support: info.support,
      durationSecs: info.media?.durationSecs ?? null,
      createSession: (caps, opts) => api.streams.create(file.id, caps, opts),
      subtitleUrl: (trackId, offsetMs) => api.subtitleUrl(file.id, trackId, offsetMs),
      startAt: resumedAt,
    }),
    // resumedAt only matters for the first load; leaving it out keeps "Start over" from rebuilding the source.
    [file.id, info],
  );

  function choose(id: string | null) {
    setTrackId(id);
    setOffsetMs(0);
    rememberLanguage(info.subtitles.find((x) => x.id === id)?.language ?? "off");
  }

  const heading = episode
    ? `${item.title} · S${pad(episode.seasonNumber)}E${pad(episode.episodeNumber)}${episode.title ? ` · ${episode.title}` : ""}`
    : `${item.title}${item.year ? ` (${item.year})` : ""}`;
  usePageTitle(heading);
  const defaultAudio = audioTracks.find((a) => a.isDefault)?.index ?? null;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <Link to={`/library/${item.id}`} className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-100">
        <ArrowLeft className="size-4" aria-hidden="true" /> {item.title}
      </Link>

      <VideoPlayer
        ref={player}
        source={source}
        subtitle={track}
        subtitleOffsetMs={offsetMs}
        audioIndex={audioIndex}
        onError={onError}
        onProgress={onProgress}
        overlay={
          ended && info.next && info.next.options.length > 0 ? (
            <UpNext next={info.next} onPlay={playNext} busy={checkingNext} note={nextNote} />
          ) : null
        }
      />

      {resumedAt > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
          Resumed from {clock(resumedAt)}.
          <button
            type="button"
            onClick={() => {
              player.current?.seek(0);
              setResumedAt(0);
            }}
            className="inline-flex items-center gap-1 font-medium text-amber-300 hover:underline"
          >
            <RotateCcw className="size-3.5" aria-hidden="true" /> Start over
          </button>
        </p>
      )}

      {error && <FormAlert>{error}</FormAlert>}
      {info.support.conversionAvailable && info.decision?.mode === "transcode" && !info.support.hardwareEncoding && (info.media?.video?.height ?? 0) > 1080 && (
        <p className="text-xs text-amber-300/80">
          This {info.media!.video!.height >= 2000 ? "4K " : ""}video is being converted without hardware acceleration, so playback may pause if this
          server can't keep up. An admin can check Settings → Playback.
        </p>
      )}
      {!info.support.conversionAvailable && info.decision && info.decision.mode !== "direct" && (
        <p className="text-xs text-amber-300/80">
          This file may not play in this browser, and the server can't convert it: {info.support.conversionUnavailableReason}
        </p>
      )}

      {/* Subtitles and audio */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 text-sm">
        <label className="flex items-center gap-2 text-zinc-300">
          <Captions className="size-4 text-zinc-500" aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Subtitles</span>
          <select
            value={trackId ?? ""}
            onChange={(e) => choose(e.target.value || null)}
            className="max-w-52 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-200"
          >
            <option value="">Off</option>
            {info.subtitles.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
                {SOURCE_LABEL[t.source]}
              </option>
            ))}
          </select>
        </label>

        {track && (
          <div className="flex items-center gap-1.5 text-zinc-400" role="group" aria-label="Subtitle timing">
            <span className="mr-1">Timing</span>
            <button
              type="button"
              onClick={() => setOffsetMs((o) => o - OFFSET_STEP_MS)}
              className="rounded-md border border-zinc-700 p-1 hover:bg-zinc-800"
              aria-label="Show subtitles earlier"
              title="Earlier"
            >
              <Minus className="size-3.5" />
            </button>
            <span className="w-16 text-center tabular-nums text-zinc-200" aria-live="polite">
              {offsetMs > 0 ? "+" : ""}
              {(offsetMs / 1000).toFixed(2)}s
            </span>
            <button
              type="button"
              onClick={() => setOffsetMs((o) => o + OFFSET_STEP_MS)}
              className="rounded-md border border-zinc-700 p-1 hover:bg-zinc-800"
              aria-label="Show subtitles later"
              title="Later"
            >
              <Plus className="size-3.5" />
            </button>
            {offsetMs !== 0 && (
              <button type="button" onClick={() => setOffsetMs(0)} className="ml-1 text-xs text-amber-300 hover:underline">
                Reset
              </button>
            )}
          </div>
        )}

        {audioTracks.length > 1 && (
          <label className="flex items-center gap-2 text-zinc-300">
            <AudioLines className="size-4 text-zinc-500" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Audio</span>
            <select
              value={audioIndex ?? defaultAudio ?? ""}
              // Picking the default track again means "no override" (so direct play can resume).
              onChange={(e) => setAudioIndex(Number(e.target.value) === defaultAudio ? null : Number(e.target.value))}
              disabled={!info.support.conversionAvailable}
              title={info.support.conversionAvailable ? undefined : "Switching audio tracks needs FFmpeg on the server"}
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

        {info.subtitleSearchAvailable ? (
          <button
            type="button"
            onClick={() => setFinding(true)}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
          >
            <Search className="size-4" aria-hidden="true" /> Find subtitles
          </button>
        ) : (
          info.subtitles.length === 0 && <span className="ml-auto text-xs text-zinc-500">No subtitles for this file.</span>
        )}
      </div>

      <h1 className="text-lg font-semibold">{heading}</h1>
      <p className="text-xs text-zinc-500">
        {file.fileName} · {file.container.toUpperCase()}
        {info.media?.video ? ` · ${info.media.video.codec.toUpperCase()} ${info.media.video.width}×${info.media.video.height}` : ""}
        {file.resolution && !info.media?.video ? ` · ${file.resolution}` : ""}
      </p>

      {info.subtitleSearchAvailable && (
        <FindSubtitlesDialog
          fileId={file.id}
          open={finding}
          preferredLanguages={info.preferredLanguages}
          onClose={() => setFinding(false)}
          onPicked={(t) => {
            setFinding(false);
            setTrackId(t.id);
            setOffsetMs(0);
            rememberLanguage(t.language);
          }}
        />
      )}
    </div>
  );
}

/** Plays a library file: directly when the browser can, otherwise converted on the fly (blueprint §8). */
export function PlayerPage() {
  const { fileId = "" } = useParams();
  const [params] = useSearchParams();
  const { data, error, isPending } = usePlayback(fileId);
  if (isPending) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (error || !data) return <FormAlert>{error?.message ?? "Not found"}</FormAlert>;
  // ?from=start: "Play from the beginning" instead of resuming.
  return <Player key={fileId} info={data} fromStart={params.get("from") === "start"} />;
}
