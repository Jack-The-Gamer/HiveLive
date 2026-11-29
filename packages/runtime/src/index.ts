import { isPgliteUrl, type PrismaClient } from "@hivelive/db";
import { DbJobs, type DbJobsOptions } from "./db-jobs.js";
import type { JobBackend } from "./jobs.js";
import { DbStore, type KeyValueStore } from "./kv.js";

export { DbStore, type DbStoreOptions, type KeyValueStore } from "./kv.js";
export { type JobBackend, type JobProcessor, type JobQueue, type JobWorkerOptions, type QueuedJob } from "./jobs.js";
export { DbJobs, type DbJobsOptions } from "./db-jobs.js";
export { LibraryFolder, type LibraryFolderOptions } from "./library-folder.js";

export interface Runtime {
  kv: KeyValueStore;
  jobs: JobBackend;
}

/**
 * The key-value store and job queue for a database. On a Postgres server, events also reach other processes on
 * the same database (the API and worker run separately with --role); PGlite is always one process.
 */
export function createRuntime(
  prisma: PrismaClient,
  databaseUrl: string,
  options: { jobs?: DbJobsOptions; log?: (message: string) => void } = {},
): Runtime {
  return {
    kv: new DbStore(prisma, { listenUrl: isPgliteUrl(databaseUrl) ? null : databaseUrl, log: options.log }),
    jobs: new DbJobs(prisma, options.jobs),
  };
}
