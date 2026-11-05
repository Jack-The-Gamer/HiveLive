import { AlertTriangle, ArrowLeft, ExternalLink, Play, RefreshCw, Star, Trash2, Wand2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { MEDIA_TYPE_LABELS, type EpisodeView, type MediaFileView } from "@hivelive/shared";
import { FixMatchDialog } from "../components/library/FixMatchDialog";
import { Poster } from "../components/library/Poster";
import { Badge, Button, FormAlert } from "../components/ui";
import { useCurrentUser } from "../hooks/useAuth";
import { useLibraryItem, useLibraryRealtime, useRefreshMetadata, useRemoveLibraryItem } from "../hooks/useLibrary";
import { formatBytes } from "../lib/format";

const PLAYABLE_HINT = {
  yes: null,
  maybe: "May not play in every browser (works in Chrome and Edge for most files).",
  no: "Your browser can't play this format yet. Converting on the fly arrives in a later update.",
} as const;

function PlayLink({ file, label = "Play" }: { file: MediaFileView; label?: string }) {
  return (
    <Link
      to={`/watch/${file.id}`}
      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-sm font-semibold text-zinc-950 hover:bg-amber-300"
      title={PLAYABLE_HINT[file.playable] ?? undefined}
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

function EpisodeRow({ e }: { e: EpisodeView }) {
  return (
    <li className="flex items-start gap-3 p-3">
      {e.stillUrl ? (
        <img src={e.stillUrl} alt="" loading="lazy" className="hidden aspect-video w-32 shrink-0 rounded-md bg-zinc-800 object-cover sm:block" />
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
        {e.overview && <p className="mt-0.5 line-clamp-2 text-xs text-zinc-400">{e.overview}</p>}
        {e.file && <FileLine file={e.file} />}
      </div>
      {e.file && <PlayLink file={e.file} />}
    </li>
  );
}

export function LibraryItemPage() {
  useLibraryRealtime();
  const { id = "" } = useParams();
  const { data: item, isPending, error } = useLibraryItem(id);
  const { data: user } = useCurrentUser();
  const remove = useRemoveLibraryItem();
  const refresh = useRefreshMetadata(id);
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [fixing, setFixing] = useState(false);

  if (isPending) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (error || !item) return <FormAlert>{error?.message ?? "Not found"}</FormAlert>;

  const isAdmin = user?.role === "ADMIN";
  const firstPlayable = item.files[0] ?? item.seasons.flatMap((s) => s.episodes).find((e) => e.file)?.file ?? null;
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
                    {item.seasonCount} season{item.seasonCount === 1 ? "" : "s"} · {item.episodeCount} episode
                    {item.episodeCount === 1 ? "" : "s"}
                  </span>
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
                {firstPlayable && <PlayLink file={firstPlayable} label={item.type === "MOVIE" ? "Play" : "Play first episode"} />}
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
          <span className="mr-auto text-zinc-400">Remove from the library? The original download in qBittorrent is never touched.</span>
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
      {(remove.error ?? refresh.error) && <FormAlert>{(remove.error ?? refresh.error)!.message}</FormAlert>}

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

      {item.seasons.map((season, i) => (
        <details key={season.seasonNumber} open={i === 0} className="rounded-xl border border-zinc-800">
          <summary className="flex cursor-pointer list-none items-center justify-between p-4 font-semibold">
            <span>{season.seasonNumber === 0 ? "Specials" : `Season ${season.seasonNumber}`}</span>
            <span className="text-sm font-normal text-zinc-500">
              {season.episodes.length} episode{season.episodes.length === 1 ? "" : "s"}
            </span>
          </summary>
          <ul className="divide-y divide-zinc-800 border-t border-zinc-800">
            {season.episodes.map((e) => (
              <EpisodeRow key={e.id} e={e} />
            ))}
          </ul>
        </details>
      ))}

      {isAdmin && <FixMatchDialog item={item} open={fixing} onClose={() => setFixing(false)} />}
    </div>
  );
}
