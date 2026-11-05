import { ArrowLeft, Captions, Minus, Plus, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import type { PlaybackInfo, SubtitleTrackView } from "@hivelive/shared";
import { FindSubtitlesDialog } from "../components/player/FindSubtitlesDialog";
import { FormAlert } from "../components/ui";
import { usePlayback } from "../hooks/useLibrary";
import { api } from "../lib/api";

const pad = (n: number) => String(n).padStart(2, "0");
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

function Player({ info }: { info: PlaybackInfo }) {
  const { item, episode, file } = info;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [trackId, setTrackId] = useState<string | null>(() => initialTrack(info));
  const [offsetMs, setOffsetMs] = useState(0);
  const [finding, setFinding] = useState(false);
  const track = info.subtitles.find((t) => t.id === trackId) ?? null;

  // A <track> added after the video loaded starts hidden; show the selected one.
  useEffect(() => {
    const tracks = videoRef.current?.textTracks;
    if (!tracks) return;
    for (let i = 0; i < tracks.length; i++) tracks[i]!.mode = track ? "showing" : "disabled";
  }, [track, offsetMs]);

  function choose(id: string | null) {
    setTrackId(id);
    setOffsetMs(0);
    const t = info.subtitles.find((x) => x.id === id);
    rememberLanguage(t?.language ?? "off");
  }

  const heading = episode
    ? `${item.title} · S${pad(episode.seasonNumber)}E${pad(episode.episodeNumber)}${episode.title ? ` · ${episode.title}` : ""}`
    : `${item.title}${item.year ? ` (${item.year})` : ""}`;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <Link to={`/library/${item.id}`} className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-100">
        <ArrowLeft className="size-4" aria-hidden="true" /> {item.title}
      </Link>

      <div className="overflow-hidden rounded-xl bg-black">
        <video
          ref={videoRef}
          key={file.id}
          src={api.streamUrl(file.id)}
          controls
          autoPlay
          playsInline
          preload="metadata"
          className="aspect-video w-full bg-black"
          onError={() => setFailed(true)}
        >
          {track && (
            <track
              // Re-mount on offset change so the browser re-fetches the re-timed cues.
              key={`${track.id}:${offsetMs}`}
              kind="subtitles"
              srcLang={track.language === "und" ? undefined : track.language}
              label={track.label}
              src={api.subtitleUrl(file.id, track.id, offsetMs)}
              default
              onLoad={(e) => (e.currentTarget.track.mode = "showing")}
            />
          )}
        </video>
      </div>

      {/* Subtitle controls */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 text-sm">
        <label className="flex items-center gap-2 text-zinc-300">
          <Captions className="size-4 text-zinc-500" aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Subtitles</span>
          <select
            value={trackId ?? ""}
            onChange={(e) => choose(e.target.value || null)}
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-200"
          >
            <option value="">Off</option>
            {info.subtitles.map((t: SubtitleTrackView) => (
              <option key={t.id} value={t.id}>
                {t.label}
                {t.source === "opensubtitles" ? " · OpenSubtitles" : ""}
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
        {file.resolution ? ` · ${file.resolution}` : ""}
      </p>

      {failed && (
        <FormAlert>
          {file.playable === "no"
            ? `Your browser can't play ${file.container.toUpperCase()} files directly. On-the-fly conversion arrives in a later update.`
            : "This file couldn't be played. It may use a video or audio format your browser doesn't support (try Chrome or Edge)."}
        </FormAlert>
      )}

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

/**
 * Plays an already-downloaded library file with the browser's own player, plus subtitles.
 * Byte-range streaming makes seeking work. Transcoding comes in Phase 3.
 */
export function PlayerPage() {
  const { fileId = "" } = useParams();
  const { data, error, isPending } = usePlayback(fileId);
  if (isPending) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (error || !data) return <FormAlert>{error?.message ?? "Not found"}</FormAlert>;
  return <Player key={fileId} info={data} />;
}
