/** Why the built-in client paused a torrent, stored on the download. */
export type DownloadHold = "slot" | "seed";

export interface PolicyTorrent {
  hash: string;
  /** HiveLive's status for it, as the client reports it right now. */
  status: "QUEUED" | "DOWNLOADING" | "SEEDING" | "PAUSED" | "FAILED" | "ORGANIZING" | "COMPLETE";
  progress: number;
  sizeBytes: number;
  uploadedBytes: number;
  /** When the download was added. */
  addedAt: number;
  /** When seeding began, if it has. */
  seedingSince: number | null;
  hold: DownloadHold | null;
}

export interface DownloadPolicy {
  now: number;
  /** Null: no cap. */
  maxActive: number | null;
  /** Stop once uploaded bytes reach this multiple of the size. Null: no ratio. */
  seedRatio: number | null;
  /** Stop this many hours after seeding begins. Null: no time limit. */
  seedHours: number | null;
  /** Infohashes the people's library is asking this install to keep seeding. */
  keepSeeding: ReadonlySet<string>;
}

/**
 * What the built-in client should pause or resume. A seeding limit never stops a torrent the people's library
 * is sharing. A download paused by the person using HiveLive (no hold) is left alone. Either limit, ratio or
 * time, is enough to stop seeding.
 */
export function planBuiltinDownloads(
  torrents: PolicyTorrent[],
  policy: DownloadPolicy,
): { pause: { hash: string; hold: DownloadHold }[]; resume: string[] } {
  const pause: { hash: string; hold: DownloadHold }[] = [];
  const resume: string[] = [];

  for (const torrent of torrents) {
    if (torrent.status !== "SEEDING" || policy.keepSeeding.has(torrent.hash)) continue;
    if (seedingFinished(torrent, policy)) pause.push({ hash: torrent.hash, hold: "seed" });
  }

  const pausing = new Set(pause.map((item) => item.hash));
  const active = torrents.filter((torrent) => !pausing.has(torrent.hash) && (torrent.status === "DOWNLOADING" || torrent.status === "QUEUED"));
  const cap = policy.maxActive;
  if (cap !== null && cap >= 1 && active.length > cap) {
    const extras = [...active].sort((a, b) => b.progress - a.progress || a.addedAt - b.addedAt).slice(cap);
    for (const torrent of extras) pause.push({ hash: torrent.hash, hold: "slot" });
  }

  const slots = cap === null || cap < 1 ? 0 : Math.max(0, cap - Math.min(active.length, cap));
  if (slots > 0) {
    const waiting = torrents
      .filter((torrent) => torrent.status === "PAUSED" && torrent.hold === "slot")
      .sort((a, b) => a.addedAt - b.addedAt);
    for (const torrent of waiting.slice(0, slots)) resume.push(torrent.hash);
  }

  return { pause, resume };
}

function seedingFinished(torrent: PolicyTorrent, policy: DownloadPolicy): boolean {
  const ratioHit =
    policy.seedRatio !== null &&
    policy.seedRatio > 0 &&
    torrent.sizeBytes > 0 &&
    torrent.progress >= 1 &&
    torrent.uploadedBytes / torrent.sizeBytes >= policy.seedRatio;
  const hours = policy.seedHours;
  const timeHit =
    hours !== null &&
    hours > 0 &&
    torrent.seedingSince !== null &&
    policy.now - torrent.seedingSince >= hours * 3_600_000;
  return ratioHit || timeHit;
}
