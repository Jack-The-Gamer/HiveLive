import { ArrowLeft, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { MEDIA_TYPE_LABELS, type MediaFileView } from "@hivelive/shared";
import { Poster } from "../components/library/Poster";
import { Badge, Button, FormAlert } from "../components/ui";
import { useCurrentUser } from "../hooks/useAuth";
import { useLibraryItem, useRemoveLibraryItem } from "../hooks/useLibrary";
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
        {PLAYABLE_HINT[file.playable] && <span className="text-amber-300/80">{PLAYABLE_HINT[file.playable]}</span>}
      </p>
    </div>
  );
}

export function LibraryItemPage() {
  const { id = "" } = useParams();
  const { data: item, isPending, error } = useLibraryItem(id);
  const { data: user } = useCurrentUser();
  const remove = useRemoveLibraryItem();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);

  if (isPending) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (error || !item) return <FormAlert>{error?.message ?? "Not found"}</FormAlert>;

  const firstPlayable =
    item.files[0] ?? item.seasons.flatMap((s) => s.episodes).find((e) => e.file)?.file ?? null;
  const doRemove = (deleteFiles: boolean) =>
    remove.mutate({ id: item.id, deleteFiles }, { onSuccess: () => navigate("/library", { replace: true }) });

  return (
    <div className="max-w-5xl space-y-8">
      <Link to="/library" className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-100">
        <ArrowLeft className="size-4" aria-hidden="true" /> Library
      </Link>

      <header className="flex flex-col gap-6 sm:flex-row">
        <Poster title={item.title} year={item.year} posterUrl={item.posterUrl} className="w-40 shrink-0 sm:w-48" />
        <div className="min-w-0 space-y-3">
          <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{item.title}</h1>
          <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
            <Badge tone="amber">{MEDIA_TYPE_LABELS[item.type]}</Badge>
            {item.year && <span>{item.year}</span>}
            {item.type !== "MOVIE" && (
              <span>
                {item.seasonCount} season{item.seasonCount === 1 ? "" : "s"} · {item.episodeCount} episode
                {item.episodeCount === 1 ? "" : "s"}
              </span>
            )}
            <span>{formatBytes(item.totalBytes)}</span>
          </div>
          <p className="text-sm text-zinc-500">
            {item.overview ?? "Posters, descriptions and ratings arrive when metadata lookup is added (Phase 2)."}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {firstPlayable && <PlayLink file={firstPlayable} label={item.type === "MOVIE" ? "Play" : "Play first episode"} />}
            {user?.role === "ADMIN" && (
              <Button variant="ghost" className="px-3 py-1.5" onClick={() => setConfirming((c) => !c)} aria-expanded={confirming}>
                <Trash2 className="size-4" aria-hidden="true" /> Remove
              </Button>
            )}
          </div>
          {confirming && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-sm">
              <span className="mr-auto text-zinc-400">
                Remove from the library? The original download in qBittorrent is never touched.
              </span>
              <Button variant="ghost" className="px-3 py-1.5" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button variant="secondary" className="px-3 py-1.5" disabled={remove.isPending} onClick={() => doRemove(false)}>
                Remove, keep files
              </Button>
              <Button
                variant="danger"
                className="border border-red-500/40 px-3 py-1.5"
                disabled={remove.isPending}
                onClick={() => doRemove(true)}
              >
                Remove and delete library files
              </Button>
            </div>
          )}
          {remove.error && <FormAlert>{remove.error.message}</FormAlert>}
        </div>
      </header>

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
        <details key={season.seasonNumber} open={i === 0} className="group rounded-xl border border-zinc-800">
          <summary className="flex cursor-pointer list-none items-center justify-between p-4 font-semibold">
            <span>{season.seasonNumber === 0 ? "Specials" : `Season ${season.seasonNumber}`}</span>
            <span className="text-sm font-normal text-zinc-500">
              {season.episodes.length} episode{season.episodes.length === 1 ? "" : "s"}
            </span>
          </summary>
          <ul className="divide-y divide-zinc-800 border-t border-zinc-800">
            {season.episodes.map((e) => (
              <li key={e.id} className="flex items-center gap-4 p-3">
                <span className="w-8 shrink-0 text-right text-sm text-zinc-500 tabular-nums">{e.episodeNumber}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{e.title ?? `Episode ${e.episodeNumber}`}</p>
                  {e.file && <FileLine file={e.file} />}
                </div>
                {e.file && <PlayLink file={e.file} />}
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}
