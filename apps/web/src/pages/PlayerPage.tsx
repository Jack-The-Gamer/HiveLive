import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { FormAlert } from "../components/ui";
import { usePlayback } from "../hooks/useLibrary";
import { api } from "../lib/api";

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Plays an already-downloaded library file with the browser's own player. Byte-range streaming
 * makes seeking work. Custom controls, subtitles and transcoding come in Phase 2–3.
 */
export function PlayerPage() {
  const { fileId = "" } = useParams();
  const { data, error, isPending } = usePlayback(fileId);
  const [failed, setFailed] = useState(false);

  if (isPending) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (error || !data) return <FormAlert>{error?.message ?? "Not found"}</FormAlert>;

  const { item, episode, file } = data;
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
          key={file.id}
          src={api.streamUrl(file.id)}
          controls
          autoPlay
          playsInline
          preload="metadata"
          className="aspect-video w-full bg-black"
          onError={() => setFailed(true)}
        >
          <track kind="captions" />
        </video>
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
    </div>
  );
}
