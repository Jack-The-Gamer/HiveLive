import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaClient, type PrismaClient } from "@hivelive/db";
import { DbStore } from "../src/kv.js";

// PGlite in memory: no server needed. Cross-process events (Postgres LISTEN/NOTIFY) are tested in apps/api.
let prisma: PrismaClient;
let kv: DbStore;

beforeAll(async () => {
  prisma = createPrismaClient("pglite:memory");
  await prisma.$connect();
}, 30_000);
afterAll(() => prisma.$disconnect());
beforeEach(async () => {
  kv = new DbStore(prisma);
  await kv.flush();
});
afterEach(async () => {
  vi.useRealTimers();
  await kv.close();
});

/** Moves only the clock the store reads (Date), so Prisma and PGlite keep their real timers. */
function clockAt(ms: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ms);
}

describe("DbStore", () => {
  it("expires keys and slides expiry on touch", async () => {
    const start = Date.now();
    clockAt(start);
    await kv.set("a", "1", 10);
    await kv.set("b", "2");
    clockAt(start + 8_000);
    expect(await kv.touch("a", 10)).toBe("1");
    clockAt(start + 16_000);
    expect(await kv.get("a")).toBe("1");
    clockAt(start + 19_000);
    expect(await kv.get("a")).toBeNull();
    expect(await kv.touch("a", 10)).toBeNull();
    expect(await kv.get("b")).toBe("2");
  });

  it("only writes a touch when the expiry moves noticeably", async () => {
    await kv.set("s", "x", 3_600);
    const before = await prisma.kvEntry.findUnique({ where: { key: "s" } });
    await kv.touch("s", 3_600);
    expect((await prisma.kvEntry.findUnique({ where: { key: "s" } }))?.expiresAt).toBe(before?.expiresAt);
    clockAt(Date.now() + 120_000);
    await kv.touch("s", 3_600);
    expect((await prisma.kvEntry.findUnique({ where: { key: "s" } }))!.expiresAt! > before!.expiresAt!).toBe(true);
  });

  it("counts atomically, and restarts a count whose window has expired", async () => {
    const counts = await Promise.all(Array.from({ length: 20 }, () => kv.incr("hits", 60)));
    expect(counts.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(await kv.incr("gen")).toBe(1);
    expect(await kv.incr("gen")).toBe(2);
    clockAt(Date.now() + 61_000);
    expect(await kv.incr("hits", 60)).toBe(1);
    expect(await kv.incr("gen")).toBe(3);
  });

  it("lists by prefix (ignoring expired keys and LIKE wildcards) and deletes", async () => {
    await kv.setMany([
      { key: "hl:x:1", value: "a", ttlSeconds: 60 },
      { key: "hl:x:2", value: "b" },
      { key: "hl:y:1", value: "c" },
      { key: "hl_x_3", value: "d" },
      { key: "hl:x:old", value: "e", ttlSeconds: 1 },
    ]);
    clockAt(Date.now() + 2_000);
    expect((await kv.keys("hl:x:")).sort()).toEqual(["hl:x:1", "hl:x:2"]);
    expect(await kv.keys("hl_x_")).toEqual(["hl_x_3"]);
    await kv.del("hl:x:1", "hl:x:2");
    expect(await kv.keys("hl:x:")).toEqual([]);
  });

  it("keeps values across store instances (restarts)", async () => {
    await kv.set("hl:session:abc", "{}", 3_600);
    const again = new DbStore(prisma);
    expect(await again.get("hl:session:abc")).toBe("{}");
    await again.close();
  });

  it("delivers published messages to subscribers in this process, asynchronously", async () => {
    const got: string[] = [];
    const unsubscribe = await kv.subscribe("ch", (m) => got.push(m));
    expect(await kv.publish("ch", "one")).toBe(1);
    expect(got).toEqual([]);
    await new Promise((r) => setImmediate(r));
    expect(got).toEqual(["one"]);
    await unsubscribe();
    expect(await kv.publish("ch", "two")).toBe(0);
  });
});
