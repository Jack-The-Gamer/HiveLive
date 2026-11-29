import { useEffect, useRef, useState } from "react";
import type { NextEpisodeOption, NextEpisodePlay } from "@hivelive/shared";
import { formatBytes } from "../../lib/format";

const pad = (n: number) => String(n).padStart(2, "0");
const COUNTDOWN_SECS = 10;

function optionKey(option: NextEpisodeOption): string {
  return option.fileId ?? option.stream?.infoHash ?? `${option.quality ?? ""}:${option.sizeBytes}`;
}

function optionLabel(option: NextEpisodeOption): string {
  const quality = option.quality ?? "Unknown quality";
  const where = option.fileId ? "In your library" : `${option.seeders} seeding`;
  return `${quality} · ${formatBytes(option.sizeBytes)} · ${where}`;
}

/**
 * After an episode ends: the releases that can play the next one, best first.
 * The first starts after 10 seconds unless you pick one, pause auto-play, or leave the player.
 */
export function UpNext({
  next,
  onPlay,
  busy = false,
  note = null,
}: {
  next: NextEpisodePlay;
  onPlay: (option: NextEpisodeOption) => void;
  /** A swarm lookup is in progress. The countdown waits. */
  busy?: boolean;
  note?: string | null;
}) {
  const [left, setLeft] = useState(COUNTDOWN_SECS);
  const [paused, setPaused] = useState(false);
  const chosen = useRef(false);
  const first = next.options[0];

  useEffect(() => {
    if (paused || busy || chosen.current || !first) return;
    if (left <= 0) {
      chosen.current = true;
      onPlay(first);
      return;
    }
    const timer = window.setTimeout(() => setLeft((secs) => secs - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [left, paused, busy, first, onPlay]);

  function choose(option: NextEpisodeOption) {
    if (chosen.current) return;
    chosen.current = true;
    onPlay(option);
  }

  const heading = `S${pad(next.seasonNumber)}E${pad(next.episodeNumber)}${next.title ? ` · ${next.title}` : ""}`;
  const status =
    note ??
    (busy
      ? "Looking for someone sharing it…"
      : paused
        ? "Auto-play paused"
        : next.options.length > 1
          ? `Starting the first one in ${left}s`
          : `Starting in ${left}s`);

  return (
    <div className="w-80 max-w-[calc(100vw-2rem)] rounded-xl bg-zinc-900/95 p-4 text-sm text-zinc-100 shadow-2xl ring-1 ring-white/10">
      <p role="status" className="text-xs font-medium tracking-wide text-zinc-400 uppercase">
        {status}
      </p>
      <p className="mt-1 font-semibold">{heading}</p>
      <ul className="mt-3 max-h-48 space-y-1.5 overflow-y-auto">
        {next.options.map((option, index) => (
          <li key={optionKey(option)}>
            <button
              type="button"
              onClick={() => choose(option)}
              disabled={busy}
              className={`min-h-9 w-full rounded-lg px-3 py-2 text-left hover:bg-white/10 disabled:opacity-60 ${index === 0 && !paused && !busy ? "bg-white/10" : ""}`}
            >
              {optionLabel(option)}
              {index === 0 && !paused && !busy && <span className="mt-0.5 block text-xs text-zinc-400">Starts if you don't pick</span>}
            </button>
          </li>
        ))}
      </ul>
      {!paused && !busy && (
        <button type="button" onClick={() => setPaused(true)} className="mt-3 min-h-9 rounded-lg px-3 py-2 text-zinc-300 hover:bg-white/10">
          Pause auto-play
        </button>
      )}
    </div>
  );
}
