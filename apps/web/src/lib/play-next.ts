import type { NavigateFunction } from "react-router";
import type { NextEpisodeOption } from "@hivelive/shared";
import { ApiError, api } from "./api";

function sameOption(a: NextEpisodeOption, b: NextEpisodeOption): boolean {
  return Boolean(a.fileId && a.fileId === b.fileId) || Boolean(a.stream && b.stream && a.stream.infoHash === b.stream.infoHash);
}

/**
 * Starts `chosen`, then the later releases in the same order when a torrent's swarm is empty.
 * A library file plays immediately. A failed lookup does not skip the release: playback finds out itself.
 * Returns false when every remaining torrent had nobody sharing it.
 */
export async function openNextEpisode(options: NextEpisodeOption[], chosen: NextEpisodeOption, navigate: NavigateFunction): Promise<boolean> {
  const from = Math.max(0, options.findIndex((option) => sameOption(option, chosen)));
  for (const option of options.slice(from)) {
    if (option.fileId) {
      navigate(`/watch/${option.fileId}`);
      return true;
    }
    if (!option.stream) continue;
    let present = true;
    try {
      present = (await api.previews.swarm(option.stream.infoHash)).present;
    } catch (err) {
      if (err instanceof ApiError && err.code === "SUSPENDED") throw err;
    }
    if (!present) continue;
    const view = await api.previews.start({
      infoHash: option.stream.infoHash,
      title: option.stream.title,
      sizeBytes: option.stream.sizeBytes,
    });
    navigate(`/preview/${view.id}`);
    return true;
  }
  return false;
}
