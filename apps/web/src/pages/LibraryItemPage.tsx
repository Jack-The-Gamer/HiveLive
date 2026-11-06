import { AlertTriangle, ArrowLeft, Bell, BellRing, Check, CircleCheck, ExternalLink, Heart, Play, RefreshCw, Search, Star, Trash2, Wand2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { isResumable, MEDIA_TYPE_LABELS, type EpisodeView, type MediaFileView, type ProgressView, type SeasonView } from "@hivelive/shared";
import { FixMatchDialog } from "../components/library/FixMatchDialog";
import { Poster } from "../components/library/Poster";
import { Badge, Button, FormAlert } from "../components/ui";
import { useCurrentUser } from "../hooks/useAuth";
import { useLibraryItem, useLibraryRealtime, useRefreshMetadata, useRemoveLibraryItem } from "../hooks/useLibrary";
import { useSetFollowing } from "../hooks/useNotifications";
import { useWatchActions } from "../hooks/useWatch";
import { formatBytes } from "../lib/format";
import { usePageTitle } from "../hooks/usePageTitle";

const PLAYABLE_HINT = {
  yes: null,
  maybe: null,
  no: "Converted while it plays (needs FFmpeg on the server).",
} as const;

const pad = (n: number) => String(n).padStart(2, "0");

/** Air dates are calendar dates stored as UTC midnight: compare and show them in UTC so they don't shift a day. */
const hasAired = (e: EpisodeView) => e.airDate !== null && new Date(e.airDate).getTime() <= Date.now();
const airDateLabel = (iso: string) => new Date(iso).toLocaleDateString(undefined, { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const AIRING_LABEL: Record<string, string> = { airing: "Airing", ended: "Ended", upcoming: "Upcoming" };

function clock(secs: number) {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(Math.floor(secs % 60))}` : `${m}:${pad(Math.floor(secs % 60))}`;
}

function PlayLink({ file, label = "Play", fromStart = false }: { file: MediaFileView | { id: string; playable?: undefined }; label?: string; fromStart?: boolean }) {
  return (
    <Link
      to={`/watch/${file.id}${fromStart ? "?from=start" : ""}`}
      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-sm font-semibold text-zinc-950 hover:bg-amber-300"
      title={(file.playable && PLAYABLE_HINT[file.playable]) ?? undefined}
    >
      <Play className="size-3.5 fill-current" aria-hidden="true" />
      {label}
    </Link>
  );
}

function FileLine({ file }: { file: MediaFileView }) {
  return (
    <div className="min-w-0 text-xs text-zinc-500">
      <p className="truncate" title={file.relativePath}>
        {file.relativePath}
      </p>
      <p className="mt-0.5 flex flex-wrap gap-x-2">
        <span>{formatBytes(file.sizeBytes)}</span>
        <span className="uppercase">{file.container}</span>
        {file.resolution && <span>{file.resolution}</span>}
        {file.subtitleLanguages.length > 0 && (
          <span title="Subtitles">CC {file.subtitleLanguages.map((l) => l.toUpperCase()).join(" ")}</span>
        )}
        {PLAYABLE_HINT[file.playable] && <span className="text-amber-300/80">{PLAYABLE_HINT[file.playable]}</span>}
      </p>
    </div>
  );
}

/** Thin bar showing how far into a video you are. */
function ProgressBar({ progress, className = "" }: { progress: ProgressView | null; className?: string }) {
  if (!progress || !isResumable(progress) || !progress.durationSecs) return null;
  return (
    <div className={`h-1 overflow-hidden rounded-full bg-white/15 ${className}`} title={`Stopped at ${clock(progress.positionSecs)}`}>
      <div className="h-full bg-amber-400" style={{ width: `${Math.min(100, (progress.positionSecs / progress.durationSecs) * 100)}%` }} />
    </div>
  );
}

function WatchedToggle({ watched, label, onChange, disabled }: { watched: boolean; label: string; onChange: (w: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={watched}
      aria-label={`${label}: ${watched ? "watched" : "not watched"}`}
      title={watched ? "Watched. Click to mark as not watched" : "Mark as watched"}
      disabled={disabled}
      onClick={() => onChange(!watched)}
      className={`shrink-0 rounded-full p-1 transition-colors disabled:opacity-50 ${watched ? "text-emerald-400 hover:text-emerald-300" : "text-zinc-500 hover:text-zinc-300"}`}
    >
      <CircleCheck className="size-5" />
    </button>
  );
}

function EpisodeRow({
  e,
  code,
  showTitle,
  isNext,
  onWatched,
  busy,
}: {
  e: EpisodeView;
  /** "S01E02", for searching. */
  code: string;
  showTitle: string;
  isNext: boolean;
  onWatched: (w: boolean) => void;
  busy: boolean;
}) {
  const watched = e.progress?.watched ?? false;
  const resumable = isResumable(e.progress);
  const aired = hasAired(e);
  const missing = !e.file;
  return (
    <li className={`flex items-start gap-3 p-3 ${isNext ? "bg-amber-400/5" : ""} ${missing && !aired ? "opacity-60" : ""}`}>
      {e.file || aired ? (
        <WatchedToggle watched={watched} label={`Episode ${e.episodeNumber}`} onChange={onWatched} disabled={busy} />
      ) : (
        <span className="w-7 shrink-0" aria-hidden="true" />
      )}
      {e.stillUrl ? (
        <div className="relative hidden w-32 shrink-0 sm:block">
          <img src={e.stillUrl} alt="" loading="lazy" className={`aspect-video w-full rounded-md bg-zinc-800 object-cover ${watched ? "opacity-50" : ""}`} />
          <ProgressBar progress={e.progress} className="absolute inset-x-1 bottom-1" />
        </div>
      ) : (
        <span className="w-8 shrink-0 pt-0.5 text-right text-sm text-zinc-500 tabular-nums">{e.episodeNumber}</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {e.stillUrl && <span className="text-zinc-500">{e.episodeNumber}. </span>}
          {e.title ?? `Episode ${e.episodeNumber}`}
          {e.airDate && (
            // Air dates are calendar dates stored as UTC midnight; show them in UTC so they don't shift a day.
            <span className="ml-2 text-xs font-normal text-zinc-500">
              {new Date(e.airDate).toLocaleDateString(undefined, { timeZone: "UTC" })}
            </span>
          )}
        </p>
        {isNext && <p className="mt-0.5 text-xs font-medium text-amber-300">Up next</p>}
        {e.overview && <p className="mt-0.5 line-clamp-2 text-xs text-zinc-400">{e.overview}</p>}
        {!e.stillUrl && <ProgressBar progress={e.progress} className="mt-1.5 max-w-48" />}
        {e.file && <FileLine file={e.file} />}
      </div>
      {e.file ? (
        <PlayLink file={e.file} label={resumable ? "Resume" : "Play"} />
      ) : aired ? (
        <Link
          to={`/search?q=${encodeURIComponent(`${showTitle} ${code}`)}`}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-zinc-300 hover:bg-zinc-800"
          title="Not in your library yet"
        >
          <Search className="size-3.5" aria-hidden="true" /> Find
        </Link>
      ) : (
        <span className="shrink-0 pt-1 text-xs whitespace-nowrap text-zinc-500">{e.airDate ? `Airs ${airDateLabel(e.airDate)}` : "Not aired yet"}</span>
      )}
    </li>
  );
}

function SeasonHeader({ season, onWatched, busy }: { season: SeasonView; onWatched: (w: boolean) => void; busy: boolean }) {
  // Episodes that haven't aired (and aren't here) can't be watched yet, so they don't count.
  const watchable = season.episodes.filter((e) => e.file || hasAired(e));
  const watched = watchable.filter((e) => e.progress?.watched).length;
  const all = watched === watchable.length && watched > 0;
  return (
    <summary className="flex cursor-pointer list-none items-center gap-3 p-4">
      <span className="font-semibold whitespace-nowrap">{season.seasonNumber === 0 ? "Specials" : `Season ${season.seasonNumber}`}</span>
      <span className="text-sm whitespace-nowrap text-zinc-500">
        {watched > 0 ? `${watched} of ${watchable.length} watched` : `${season.episodes.length} episode${season.episodes.length === 1 ? "" : "s"}`}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={(ev) => {
          ev.preventDefault(); // don't toggle the <details>
          onWatched(!all);
        }}
        className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs whitespace-nowrap text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
        aria-label={all ? "Mark season unwatched" : "Mark season watched"}
      >
        <Check className="size-3.5" aria-hidden="true" /> {all ? "Mark unwatched" : "Mark watched"}
      </button>
    </summary>
  );
}

export function LibraryItemPage() {
  useLibraryRealtime();
  const { id = "" } = useParams();
  const { data: item, isPending, error } = useLibraryItem(id);
  usePageTitle(item?.title);
  const { data: user } = useCurrentUser();
  const remove = useRemoveLibraryItem();
  const refresh = useRefreshMetadata(id);
  const { setWatched, setFavorite } = useWatchActions(id);
  const setFollowing = useSetFollowing(id);
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [fixing, setFixing] = useState(false);

  if (isPending) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (error || !item) return <FormAlert>{error?.message ?? "Not found"}</FormAlert>;

  const isAdmin = user?.role === "ADMIN";
  const firstPlayable = item.files[0] ?? item.seasons.flatMap((s) => s.episodes).find((e) => e.file)?.file ?? null;
  const isMovie = item.type === "MOVIE";
  const { watch, nextUp, progress } = item;
  const nextLabel = nextUp && `S${pad(nextUp.seasonNumber)}E${pad(nextUp.episodeNumber)}`;
  // The season to open: where you're up to, else the first.
  const openSeason = nextUp?.seasonNumber ?? item.seasons[0]?.seasonNumber;
  const watchBusy = setWatched.isPending;
  const doRemove = (deleteFiles: boolean) =>
    remove.mutate({ id: item.id, deleteFiles }, { onSuccess: () => navigate("/library", { replace: true }) });

  return (
    <div className="max-w-5xl space-y-8">
      {/* Backdrop hero (blueprint §16) */}
      <div className="relative -mx-4 -mt-6 overflow-hidden md:-mx-10 md:-mt-10">
        {item.backdropUrl && (
          <>
            <img src={item.backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-40" />
            <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/80 to-zinc-950/30" />
          </>
        )}
        <div className="relative space-y-6 px-4 pt-6 pb-2 md:px-10 md:pt-10">
          <Link to="/library" className="inline-flex items-center gap-1.5 text-sm text-zinc-300 hover:text-zinc-100">
            <ArrowLeft className="size-4" aria-hidden="true" /> Library
          </Link>

          <header className="flex flex-col gap-6 sm:flex-row">
            <Poster title={item.title} year={item.year} posterUrl={item.posterUrl} className="w-40 shrink-0 shadow-2xl sm:w-52" />
            <div className="min-w-0 space-y-3">
              <h1 className="text-2xl font-semibold tracking-tight md:text-4xl">{item.title}</h1>
              {item.originalTitle && item.originalTitle !== item.title && (
                <p className="text-sm text-zinc-400">{item.originalTitle}</p>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-zinc-300">
                <Badge tone="amber">{MEDIA_TYPE_LABELS[item.type]}</Badge>
                {item.year && <span>{item.year}</span>}
                {item.rating !== null && (
                  <span className="inline-flex items-center gap-1">
                    <Star className="size-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                    {item.rating.toFixed(1)}
                    <span className="sr-only">out of 10</span>
                  </span>
                )}
                {item.runtimeMins && <span>{item.runtimeMins} min</span>}
                {item.type !== "MOVIE" && (
                  <span>
                    {item.episodeCount} episode{item.episodeCount === 1 ? "" : "s"} in your library
                  </span>
                )}
                {item.airingStatus && AIRING_LABEL[item.airingStatus] && (
                  <Badge tone={item.airingStatus === "airing" ? "green" : "neutral"}>{AIRING_LABEL[item.airingStatus]}</Badge>
                )}
                <span className="text-zinc-500">{formatBytes(item.totalBytes)}</span>
              </div>
              {item.genres.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {item.genres.map((g) => (
                    <span key={g} className="rounded-full border border-zinc-700 px-2.5 py-0.5 text-xs text-zinc-300">
                      {g}
                    </span>
                  ))}
                </div>
              )}
              {item.tagline && <p className="text-sm text-zinc-400 italic">{item.tagline}</p>}
              <p className="max-w-2xl text-sm leading-relaxed whitespace-pre-line text-zinc-300">
                {item.overview ?? "No description yet."}
              </p>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {isMovie && firstPlayable && isResumable(progress) ? (
                  <>
                    <PlayLink file={firstPlayable} label={`Resume from ${clock(progress!.positionSecs)}`} />
                    <PlayLink file={firstPlayable} label="Play from start" fromStart />
                  </>
                ) : isMovie && firstPlayable ? (
                  <PlayLink file={firstPlayable} label="Play" />
                ) : nextUp ? (
                  <PlayLink file={{ id: nextUp.fileId }} label={`${nextUp.positionSecs > 0 ? "Resume" : "Play"} ${nextLabel}`} />
                ) : (
                  firstPlayable && <PlayLink file={firstPlayable} label="Play first episode" />
                )}
                <Button
                  variant="ghost"
                  className="px-3 py-1.5"
                  aria-pressed={watch.favorite}
                  disabled={setFavorite.isPending}
                  onClick={() => setFavorite.mutate(!watch.favorite)}
                >
                  <Heart className={`size-4 ${watch.favorite ? "fill-rose-400 text-rose-400" : ""}`} aria-hidden="true" />
                  {watch.favorite ? "Favorite" : "Add to favorites"}
                </Button>
                {!isMovie && (
                  <Button
                    variant="ghost"
                    className="px-3 py-1.5"
                    aria-pressed={item.following}
                    disabled={setFollowing.isPending}
                    onClick={() => setFollowing.mutate(!item.following)}
                    title={item.following ? "You'll be notified about new episodes. Click to stop." : "Get notified when new episodes air or arrive"}
                  >
                    {item.following ? (
                      <BellRing className="size-4 text-amber-300" aria-hidden="true" />
                    ) : (
                      <Bell className="size-4" aria-hidden="true" />
                    )}
                    {item.following ? "Following" : "Follow"}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  className="px-3 py-1.5"
                  disabled={watchBusy}
                  onClick={() => setWatched.mutate({ target: { kind: "item", id: item.id }, watched: watch.status !== "watched" })}
                >
                  <CircleCheck className={`size-4 ${watch.status === "watched" ? "text-emerald-400" : ""}`} aria-hidden="true" />
                  {watch.status === "watched" ? (isMovie ? "Watched" : "All watched") : isMovie ? "Mark watched" : "Mark all watched"}
                </Button>
                {isAdmin && (
                  <>
                    <Button variant="ghost" className="px-3 py-1.5" onClick={() => setFixing(true)}>
                      <Wand2 className="size-4" aria-hidden="true" /> Fix match
                    </Button>
                    <Button
                      variant="ghost"
                      className="px-3 py-1.5"
                      disabled={refresh.isPending || refresh.isSuccess}
                      onClick={() => refresh.mutate()}
                    >
                      <RefreshCw className="size-4" aria-hidden="true" /> {refresh.isSuccess ? "Refreshing…" : "Refresh"}
                    </Button>
                    <Button variant="ghost" className="px-3 py-1.5" onClick={() => setConfirming((c) => !c)} aria-expanded={confirming}>
                      <Trash2 className="size-4" aria-hidden="true" /> Remove
                    </Button>
                  </>
                )}
                {item.externalUrl && (
                  <a
                    href={item.externalUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 px-2 text-xs text-zinc-400 hover:text-zinc-100"
                  >
                    {item.metadataProvider === "anilist" ? "AniList" : "TMDB"} <ExternalLink className="size-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>
          </header>
        </div>
      </div>

      {(item.matchStatus !== "MATCHED" || item.metadataNote) && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-sm text-amber-200">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">
            {item.metadataNote ?? "Details haven't been looked up yet."}
          </span>
          {isAdmin && item.matchStatus === "NEEDS_REVIEW" && (
            <Button variant="secondary" className="px-3 py-1.5" onClick={() => setFixing(true)}>
              Pick the right title
            </Button>
          )}
          {isAdmin && item.metadataNote?.includes("Settings") && (
            <Link to="/settings" className="font-medium underline">
              Open Settings
            </Link>
          )}
        </div>
      )}

      {confirming && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-sm">
          <span className="mr-auto text-zinc-400">Remove from the library? The original download in your download client is never touched.</span>
          <Button variant="ghost" className="px-3 py-1.5" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button variant="secondary" className="px-3 py-1.5" disabled={remove.isPending} onClick={() => doRemove(false)}>
            Remove, keep files
          </Button>
          <Button variant="danger" className="border border-red-500/40 px-3 py-1.5" disabled={remove.isPending} onClick={() => doRemove(true)}>
            Remove and delete library files
          </Button>
        </div>
      )}
      {(remove.error ?? refresh.error ?? setWatched.error ?? setFavorite.error ?? setFollowing.error) && (
        <FormAlert>{(remove.error ?? refresh.error ?? setWatched.error ?? setFavorite.error ?? setFollowing.error)!.message}</FormAlert>
      )}

      {item.cast.length > 0 && (
        <section aria-labelledby="cast-heading" className="space-y-3">
          <h2 id="cast-heading" className="text-lg font-semibold">
            Cast
          </h2>
          <ul className="flex gap-4 overflow-x-auto pb-2">
            {item.cast.map((c, i) => (
              <li key={`${c.name}-${i}`} className="w-24 shrink-0 text-center">
                {c.photoUrl ? (
                  <img src={c.photoUrl} alt="" loading="lazy" className="mx-auto size-20 rounded-full bg-zinc-800 object-cover" />
                ) : (
                  <div className="mx-auto flex size-20 items-center justify-center rounded-full bg-zinc-800 text-lg font-semibold text-zinc-500">
                    {c.name.charAt(0)}
                  </div>
                )}
                <p className="mt-2 text-xs font-medium">{c.name}</p>
                {c.character && <p className="text-xs text-zinc-500">{c.character}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {item.files.length > 0 && (
        <section aria-labelledby="files-heading" className="space-y-2">
          <h2 id="files-heading" className="text-lg font-semibold">
            Files
          </h2>
          <ul className="divide-y divide-zinc-800 rounded-xl border border-zinc-800">
            {item.files.map((f) => (
              <li key={f.id} className="flex items-center gap-4 p-3">
                <FileLine file={f} />
                <div className="ml-auto shrink-0">
                  <PlayLink file={f} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {item.seasons.map((season) => (
        <details key={season.seasonNumber} open={season.seasonNumber === openSeason} className="rounded-xl border border-zinc-800">
          <SeasonHeader
            season={season}
            busy={watchBusy}
            onWatched={(w) => setWatched.mutate({ target: { kind: "season", id: item.id, season: season.seasonNumber }, watched: w })}
          />
          <ul className="divide-y divide-zinc-800 border-t border-zinc-800">
            {season.episodes.map((e) => (
              <EpisodeRow
                key={e.id}
                e={e}
                code={`S${pad(season.seasonNumber)}E${pad(e.episodeNumber)}`}
                showTitle={item.title}
                isNext={nextUp?.episodeId === e.id}
                busy={watchBusy}
                onWatched={(w) => setWatched.mutate({ target: { kind: "episode", id: e.id }, watched: w })}
              />
            ))}
          </ul>
        </details>
      ))}

      {isAdmin && <FixMatchDialog item={item} open={fixing} onClose={() => setFixing(false)} />}
    </div>
  );
}
