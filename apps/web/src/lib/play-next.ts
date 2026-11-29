import type { NavigateFunction } from "react-router";
import type { NextEpisodePlay } from "@hivelive/shared";
import { api } from "./api";

/** Opens the release auto-play chose: a library file, or a stream of a torrent. */
export async function openNextEpisode(next: NextEpisodePlay, navigate: NavigateFunction): Promise<void> {
  if (next.fileId) {
    navigate(`/watch/${next.fileId}`);
    return;
  }
  if (!next.stream) return;
  const view = await api.previews.start({
    infoHash: next.stream.infoHash,
    title: next.stream.title,
    sizeBytes: next.stream.sizeBytes,
  });
  navigate(`/preview/${view.id}`);
}
