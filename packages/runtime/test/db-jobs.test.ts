import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient, type PrismaClient } from "@hivelive/db";
import { DbJobs } from "../src/db-jobs.js";
import type { QueuedJob } from "../src/jobs.js";

// PGlite in memory: lite mode's own database, no server needed.
let prisma: PrismaClient;

beforeAll(async () => {
  prisma = createPrismaClient("pglite:memory");
  await prisma.$connect();
}, 30_000);
afterAll(() => prisma.$disconnect());
beforeEach(() => prisma.backgroundJob.deleteMany());

const until = async (check: () => Promise<boolean> | boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("DbJobs", () => {
  it("runs added jobs, at most `concurrency` at a time, and records failures", async () => {
    const jobs = new DbJobs(prisma, { pollMs: 50 });
    const q = jobs.queue<{ n: number }>("q");
    let active = 0;
    let peak = 0;
    const done: number[] = [];
    const failed: string[] = [];
    jobs.work<{ n: number }>(
      "q",
      async (job) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 30));
        active--;
        if (job.data.n === 3) throw new Error("bad three");
        done.push(job.data.n);
      },
      { concurrency: 2, onFailed: (job: QueuedJob, err) => failed.push(`${(job.data as { n: number }).n}: ${err.message}`) },
    );
    await q.addBulk([1, 2, 3, 4, 5].map((n) => ({ name: "job", data: { n } })));
    await until(() => done.length + failed.length === 5);
    expect(done.sort()).toEqual([1, 2, 4, 5]);
    expect(failed).toEqual(["3: bad three"]);
    expect(peak).toBe(2);
    await jobs.close();
    const rows = await prisma.backgroundJob.findMany({ where: { queue: "q" } });
    expect(rows.filter((r) => r.status === "FAILED").map((r) => r.error)).toEqual(["bad three"]);
    expect(await q.pending()).toEqual([]);
  });

  it("keeps jobs until a worker runs them, and reruns jobs interrupted by a restart", async () => {
    const before = new DbJobs(prisma);
    await before.queue("q").add("later", { a: 1 });
    expect(await before.queue("q").pending()).toEqual([{ name: "later", data: { a: 1 } }]);
    // A job that was running when the process stopped.
    await prisma.backgroundJob.create({ data: { queue: "q", name: "interrupted", data: {}, status: "ACTIVE" } });

    const after = new DbJobs(prisma, { pollMs: 50 });
    const ran: string[] = [];
    after.work("q", async (job) => void ran.push(job.name), { concurrency: 1 });
    await until(() => ran.length === 2);
    expect(ran.sort()).toEqual(["interrupted", "later"]);
    await after.close();
  });

  it("repeats scheduled jobs, keeping one schedule per id", async () => {
    const jobs = new DbJobs(prisma, { pollMs: 50 });
    await jobs.schedule("s", "every", 1_000, { name: "tick", data: {} });
    await jobs.schedule("s", "every", 1_000, { name: "tick", data: {} });
    expect(await prisma.backgroundJob.count({ where: { schedulerId: "every" } })).toBe(1);

    let ticks = 0;
    jobs.work("s", async () => void ticks++, { concurrency: 1 });
    await until(() => ticks === 1);
    // The next run is queued for a second later.
    const next = await prisma.backgroundJob.findFirstOrThrow({ where: { schedulerId: "every", status: "WAITING" } });
    expect(next.runAt.getTime()).toBeGreaterThan(Date.now() + 500);
    await until(() => ticks === 2, 3_000);
    await jobs.close();
  });

  it("lets close() wait for running jobs", async () => {
    const jobs = new DbJobs(prisma, { pollMs: 50 });
    let finished = false;
    jobs.work(
      "slow",
      async () => {
        await new Promise((r) => setTimeout(r, 200));
        finished = true;
      },
      { concurrency: 1 },
    );
    await jobs.queue("slow").add("x", {});
    await until(async () => (await prisma.backgroundJob.count({ where: { status: "ACTIVE" } })) === 1);
    await jobs.close();
    expect(finished).toBe(true);
  });
});
