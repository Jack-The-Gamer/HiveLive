import { describe, expect, it } from "vitest";
import { planBuiltinDownloads, type PolicyTorrent } from "../src/download-policy.js";

const now = 1_000_000_000_000;

function torrent(patch: Partial<PolicyTorrent> & Pick<PolicyTorrent, "hash" | "status">): PolicyTorrent {
  return {
    progress: 0.2,
    sizeBytes: 1000,
    uploadedBytes: 0,
    addedAt: now - 10_000,
    seedingSince: null,
    hold: null,
    ...patch,
  };
}

describe("planBuiltinDownloads", () => {
  it("pauses seeding once the ratio or the time is reached, and leaves a shared title seeding", () => {
    const plan = planBuiltinDownloads(
      [
        torrent({ hash: "ratio", status: "SEEDING", progress: 1, uploadedBytes: 2000, seedingSince: now }),
        torrent({ hash: "time", status: "SEEDING", progress: 1, uploadedBytes: 10, seedingSince: now - 3 * 3_600_000 }),
        torrent({ hash: "shared", status: "SEEDING", progress: 1, uploadedBytes: 9000, seedingSince: now - 9 * 3_600_000 }),
        torrent({ hash: "fresh", status: "SEEDING", progress: 1, uploadedBytes: 10, seedingSince: now }),
      ],
      { now, maxActive: null, seedRatio: 2, seedHours: 2, keepSeeding: new Set(["shared"]) },
    );
    expect(plan.pause.map((item) => item.hash).sort()).toEqual(["ratio", "time"]);
    expect(plan.pause.every((item) => item.hold === "seed")).toBe(true);
    expect(plan.resume).toEqual([]);
  });

  it("holds the least-finished downloads over the cap, and resumes the oldest one waiting for a slot", () => {
    const plan = planBuiltinDownloads(
      [
        torrent({ hash: "far", status: "DOWNLOADING", progress: 0.8, addedAt: now - 5_000 }),
        torrent({ hash: "early", status: "DOWNLOADING", progress: 0.1, addedAt: now - 4_000 }),
        torrent({ hash: "newer", status: "DOWNLOADING", progress: 0.1, addedAt: now - 1_000 }),
        torrent({ hash: "waiting", status: "PAUSED", hold: "slot", addedAt: now - 20_000 }),
        torrent({ hash: "mine", status: "PAUSED", hold: null, addedAt: now - 30_000 }),
      ],
      { now, maxActive: 1, seedRatio: null, seedHours: null, keepSeeding: new Set() },
    );
    expect(plan.pause.map((item) => item.hash).sort()).toEqual(["early", "newer"]);
    expect(plan.resume).toEqual([]);
  });

  it("resumes a torrent that is waiting for a slot when one is free, and not one the person paused", () => {
    const plan = planBuiltinDownloads(
      [
        torrent({ hash: "running", status: "DOWNLOADING", progress: 0.4 }),
        torrent({ hash: "older", status: "PAUSED", hold: "slot", addedAt: now - 50_000 }),
        torrent({ hash: "newer", status: "PAUSED", hold: "slot", addedAt: now - 10_000 }),
        torrent({ hash: "mine", status: "PAUSED", hold: null }),
        torrent({ hash: "done", status: "PAUSED", hold: "seed" }),
      ],
      { now, maxActive: 2, seedRatio: null, seedHours: null, keepSeeding: new Set() },
    );
    expect(plan.pause).toEqual([]);
    expect(plan.resume).toEqual(["older"]);
  });
});
