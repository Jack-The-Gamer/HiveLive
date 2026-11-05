import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";

/** What a job handler receives. BullMQ's Job fits this shape. */
export interface QueuedJob<T = unknown> {
  id?: string;
  name: string;
  data: T;
}

export type JobProcessor<T = unknown> = (job: QueuedJob<T>) => Promise<unknown>;

export interface JobOptions {
  /** How many finished jobs to keep for inspection (BullMQ only; lite mode keeps a fixed number). */
  removeOnComplete?: number;
  removeOnFail?: number;
}

export interface JobQueue<T = unknown> {
  add(name: string, data: T, opts?: JobOptions): Promise<void>;
  addBulk(jobs: Array<{ name: string; data: T; opts?: JobOptions }>): Promise<void>;
  /** Jobs that haven't started yet (tests and diagnostics). */
  pending(): Promise<Array<{ name: string; data: T }>>;
  /** Removes every job in the queue (tests). */
  clear(): Promise<void>;
}

export interface JobWorkerOptions {
  concurrency: number;
  onFailed?: (job: QueuedJob, err: Error) => void;
}

/**
 * Background jobs (organize, enrich, probe, new-episode checks). BullMQ on Redis in the normal setup; a table in
 * the database in lite mode.
 */
export interface JobBackend {
  queue<T>(name: string): JobQueue<T>;
  /** Starts handling a queue's jobs. Stops on close(). */
  work<T>(name: string, processor: JobProcessor<T>, opts: JobWorkerOptions): void;
  /** Adds the job every everyMs, across restarts (one schedule per id, however many processes call this). */
  schedule<T>(queue: string, schedulerId: string, everyMs: number, job: { name: string; data: T; opts?: JobOptions }): Promise<void>;
  /** Stops the workers (letting running jobs finish) and closes the queues. */
  close(): Promise<void>;
}

export class BullJobs implements JobBackend {
  /** BullMQ needs connections that never give up retrying. */
  private readonly connection: Redis;
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];

  constructor(redisUrl: string) {
    this.connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  }

  private bull(name: string): Queue {
    let q = this.queues.get(name);
    if (!q) this.queues.set(name, (q = new Queue(name, { connection: this.connection })));
    return q;
  }

  queue<T>(name: string): JobQueue<T> {
    const q = () => this.bull(name);
    return {
      add: async (jobName, data, opts) => void (await q().add(jobName, data, opts)),
      addBulk: async (jobs) => void (await q().addBulk(jobs)),
      pending: async () =>
        (await q().getJobs(["waiting", "delayed", "prioritized"])).map((j) => ({ name: j.name, data: j.data as T })),
      clear: () => q().obliterate({ force: true }),
    };
  }

  work<T>(name: string, processor: JobProcessor<T>, opts: JobWorkerOptions): void {
    const worker = new Worker(name, (job) => processor(job), { connection: this.connection, concurrency: opts.concurrency });
    worker.on("failed", (job, err) => job && opts.onFailed?.(job, err));
    this.workers.push(worker);
  }

  async schedule<T>(queue: string, schedulerId: string, everyMs: number, job: { name: string; data: T; opts?: JobOptions }) {
    await this.bull(queue).upsertJobScheduler(schedulerId, { every: everyMs }, job);
  }

  async close() {
    await Promise.all(this.workers.map((w) => w.close()));
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    await this.connection.quit().catch(() => {});
  }
}
