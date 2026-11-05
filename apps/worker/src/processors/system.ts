import type { Job } from "bullmq";

/** Housekeeping jobs. "ping" lets the API or a script confirm the worker is alive. */
export async function processSystemJob(job: Job): Promise<unknown> {
  switch (job.name) {
    case "ping":
      return { pong: true, at: new Date().toISOString() };
    default:
      throw new Error(`Unknown system job "${job.name}"`);
  }
}
