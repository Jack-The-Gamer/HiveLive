import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient, type PrismaClient } from "@hivelive/db";
import { createRuntime, type Runtime } from "@hivelive/runtime";
import { testDatabaseUrl, testRuntimeIsLite } from "@hivelive/runtime/testing";
import { loadWorkspaceEnv } from "@hivelive/shared/node";

loadWorkspaceEnv();

/** Two runtimes on one Postgres database stand in for `--role api` and `--role worker` in separate processes. */
describe.skipIf(testRuntimeIsLite())("events between processes (Postgres LISTEN/NOTIFY)", () => {
  let apiDb: PrismaClient;
  let workerDb: PrismaClient;
  let api: Runtime;
  let worker: Runtime;

  beforeAll(() => {
    apiDb = createPrismaClient(testDatabaseUrl());
    workerDb = createPrismaClient(testDatabaseUrl());
    api = createRuntime(apiDb, testDatabaseUrl());
    worker = createRuntime(workerDb, testDatabaseUrl());
  });
  afterAll(async () => {
    await Promise.all([api.kv.close(), worker.kv.close()]);
    await Promise.all([apiDb.$disconnect(), workerDb.$disconnect()]);
  });

  const next = (runtime: Runtime, channel: string) =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no message within 5s")), 5_000);
      void runtime.kv.subscribe(channel, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
    });

  it("reaches a subscriber in another process, once", async () => {
    const got: string[] = [];
    await api.kv.subscribe("hl:test-a", (m) => got.push(m));
    const first = next(api, "hl:test-a");
    // Give LISTEN a moment to be registered before publishing.
    await new Promise((r) => setTimeout(r, 200));
    await worker.kv.publish("hl:test-a", "hello");
    expect(await first).toBe("hello");
    await new Promise((r) => setTimeout(r, 300));
    expect(got).toEqual(["hello"]);
  });

  it("delivers messages too big for a notification through the store", async () => {
    const message = "x".repeat(20_000);
    const got = next(api, "hl:test-b");
    await new Promise((r) => setTimeout(r, 200));
    await worker.kv.publish("hl:test-b", message);
    expect(await got).toBe(message);
  });

  it("doesn't deliver a process's own message twice", async () => {
    const got: string[] = [];
    await worker.kv.subscribe("hl:test-c", (m) => got.push(m));
    await new Promise((r) => setTimeout(r, 200));
    await worker.kv.publish("hl:test-c", "once");
    await new Promise((r) => setTimeout(r, 500));
    expect(got).toEqual(["once"]);
  });

  it("shares keys between processes", async () => {
    await worker.kv.incr("hl:test-gen");
    expect(await api.kv.get("hl:test-gen")).toBe("1");
    await api.kv.del("hl:test-gen");
  });
});
