import { EventEmitter } from "node:events";
import type { BackgroundJob, Prisma, PrismaClient } from "@hivelive/db";
import type { JobBackend, JobOptions, JobProcessor, JobQueue, JobWorkerOptions } from "./jobs.js";

export interface DbJobsOptions {
  /** How often idle workers look for due jobs (new jobs added in this process start at once). Default 1s. */
  pollMs?: number;
  /** Finished jobs kept per queue and outcome. Default 100. */
  keep?: number;
}

/**
 * Lite mode's job queue: jobs are rows in BackgroundJob, so they survive restarts without Redis. Meant for one
 * process (lite mode runs the API and worker together); claiming is a conditional update, so two processes
 * sharing a database still never run the same job twice.
 */
export class DbJobs implements JobBackend {
  private readonly added = new EventEmitter();
  private readonly workers: Array<{ stop(): Promise<void> }> = [];
  private recovered: Promise<unknown> | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: DbJobsOptions = {},
  ) {
    this.added.setMaxListeners(0);
  }

  queue<T>(name: string): JobQueue<T> {
    const { prisma } = this;
    return {
      add: async (jobName: string, data: T, _opts?: JobOptions) => {
        await prisma.backgroundJob.create({ data: { queue: name, name: jobName, data: data as Prisma.InputJsonValue } });
        this.added.emit(name);
      },
      addBulk: async (jobs) => {
        if (!jobs.length) return;
        await prisma.backgroundJob.createMany({
          data: jobs.map((j) => ({ queue: name, name: j.name, data: j.data as Prisma.InputJsonValue })),
        });
        this.added.emit(name);
      },
      pending: async () =>
        (
          await prisma.backgroundJob.findMany({ where: { queue: name, status: "WAITING" }, orderBy: [{ runAt: "asc" }, { createdAt: "asc" }] })
        ).map((j) => ({ name: j.name, data: j.data as T })),
      clear: async () => void (await prisma.backgroundJob.deleteMany({ where: { queue: name } })),
    };
  }

  work<T>(name: string, processor: JobProcessor<T>, opts: JobWorkerOptions): void {
    const { prisma } = this;
    const keep = this.options.keep ?? 100;
    // Jobs that were running when the process last stopped run again.
    this.recovered ??= prisma.backgroundJob.updateMany({ where: { status: "ACTIVE" }, data: { status: "WAITING" } });
    const recovered = this.recovered;

    const running = new Set<Promise<void>>();
    let stopped = false;
    let pumping = false;

    const claim = async (): Promise<BackgroundJob | null> => {
      // Another worker may take the row between the read and the update; then look again.
      for (let tries = 0; tries < 5; tries++) {
        const next = await prisma.backgroundJob.findFirst({
          where: { queue: name, status: "WAITING", runAt: { lte: new Date() } },
          orderBy: [{ runAt: "asc" }, { createdAt: "asc" }],
        });
        if (!next) return null;
        const { count } = await prisma.backgroundJob.updateMany({
          where: { id: next.id, status: "WAITING" },
          data: { status: "ACTIVE", attempts: { increment: 1 } },
        });
        if (count) return next;
      }
      return null;
    };

    const finish = async (job: BackgroundJob, error: Error | null) => {
      const status = error ? "FAILED" : "COMPLETED";
      await prisma.backgroundJob.update({
        where: { id: job.id },
        data: { status, error: error?.message ?? null, finishedAt: new Date() },
      });
      if (job.schedulerId && job.everySeconds) {
        // Read again: schedule() may have changed the interval while this ran.
        const current = await prisma.backgroundJob.findUnique({ where: { id: job.id }, select: { everySeconds: true } });
        const every = current?.everySeconds ?? job.everySeconds;
        const waiting = await prisma.backgroundJob.count({ where: { schedulerId: job.schedulerId, status: "WAITING" } });
        if (!waiting) {
          await prisma.backgroundJob.create({
            data: {
              queue: job.queue,
              name: job.name,
              data: job.data as Prisma.InputJsonValue,
              schedulerId: job.schedulerId,
              everySeconds: every,
              runAt: new Date(Date.now() + every * 1000),
            },
          });
        }
      }
      const old = await prisma.backgroundJob.findMany({
        where: { queue: name, status },
        orderBy: { finishedAt: "desc" },
        skip: keep,
        select: { id: true },
      });
      if (old.length) await prisma.backgroundJob.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    };

    const run = async (job: BackgroundJob) => {
      let error: Error | null = null;
      try {
        await processor({ id: job.id, name: job.name, data: job.data as T });
      } catch (err) {
        error = err instanceof Error ? err : new Error(String(err));
        opts.onFailed?.({ id: job.id, name: job.name, data: job.data }, error);
      }
      await finish(job, error).catch((err: Error) => console.error(`[${name}] couldn't record job ${job.id}: ${err.message}`));
    };

    const pump = async () => {
      if (pumping || stopped) return;
      pumping = true;
      try {
        await recovered;
        while (!stopped && running.size < opts.concurrency) {
          const job = await claim();
          if (!job) break;
          const p = run(job).finally(() => {
            running.delete(p);
            void pump();
          });
          running.add(p);
        }
      } catch (err) {
        console.error(`[${name}] job queue: ${(err as Error).message}`);
      } finally {
        pumping = false;
      }
    };

    const onAdded = () => void pump();
    this.added.on(name, onAdded);
    const timer = setInterval(() => void pump(), this.options.pollMs ?? 1000);
    timer.unref();
    void pump();

    this.workers.push({
      stop: async () => {
        stopped = true;
        clearInterval(timer);
        this.added.off(name, onAdded);
        await Promise.allSettled([...running]);
      },
    });
  }

  async schedule<T>(queue: string, schedulerId: string, everyMs: number, job: { name: string; data: T; opts?: JobOptions }) {
    const everySeconds = Math.max(1, Math.round(everyMs / 1000));
    const data = job.data as Prisma.InputJsonValue;
    const existing = await this.prisma.backgroundJob.findMany({ where: { schedulerId, status: { in: ["WAITING", "ACTIVE"] } } });
    if (!existing.length) {
      // Like BullMQ, a new schedule runs once straight away.
      await this.prisma.backgroundJob.create({ data: { queue, name: job.name, data, schedulerId, everySeconds } });
      this.added.emit(queue);
      return;
    }
    const latest = new Date(Date.now() + everySeconds * 1000);
    for (const e of existing) {
      await this.prisma.backgroundJob.update({
        where: { id: e.id },
        data: { name: job.name, data, everySeconds, ...(e.status === "WAITING" && e.runAt > latest ? { runAt: latest } : {}) },
      });
    }
  }

  async close() {
    await Promise.all(this.workers.map((w) => w.stop()));
    this.workers.length = 0;
  }
}
