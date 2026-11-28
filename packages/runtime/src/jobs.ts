/** What a job handler receives. */
export interface QueuedJob<T = unknown> {
  id?: string;
  name: string;
  data: T;
}

export type JobProcessor<T = unknown> = (job: QueuedJob<T>) => Promise<unknown>;

export interface JobQueue<T = unknown> {
  add(name: string, data: T): Promise<void>;
  addBulk(jobs: Array<{ name: string; data: T }>): Promise<void>;
  /** Jobs that haven't started yet (tests and diagnostics). */
  pending(): Promise<Array<{ name: string; data: T }>>;
  /** Removes every job in the queue (tests). */
  clear(): Promise<void>;
}

export interface JobWorkerOptions {
  concurrency: number;
  onFailed?: (job: QueuedJob, err: Error) => void;
}

/** Background jobs (organize, enrich, probe, new-episode checks), kept in the database by DbJobs. */
export interface JobBackend {
  queue<T>(name: string): JobQueue<T>;
  /** Starts handling a queue's jobs. Stops on close(). */
  work<T>(name: string, processor: JobProcessor<T>, opts: JobWorkerOptions): void;
  /** Adds the job every everyMs, across restarts (one schedule per id, however many processes call this). */
  schedule<T>(queue: string, schedulerId: string, everyMs: number, job: { name: string; data: T }): Promise<void>;
  /** Stops the workers (letting running jobs finish) and closes the queues. */
  close(): Promise<void>;
}
