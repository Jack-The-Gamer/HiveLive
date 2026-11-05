import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../src/kv.js";

describe("MemoryStore", () => {
  afterEach(() => vi.useRealTimers());

  it("expires keys and slides expiry on touch", async () => {
    vi.useFakeTimers();
    const kv = new MemoryStore();
    await kv.set("a", "1", 10);
    await kv.set("b", "2");
    vi.advanceTimersByTime(8_000);
    expect(await kv.touch("a", 10)).toBe("1");
    vi.advanceTimersByTime(8_000);
    expect(await kv.get("a")).toBe("1");
    vi.advanceTimersByTime(3_000);
    expect(await kv.get("a")).toBeNull();
    expect(await kv.get("b")).toBe("2");
    await kv.close();
  });

  it("counts, lists by prefix and deletes", async () => {
    const kv = new MemoryStore();
    expect(await kv.incr("gen")).toBe(1);
    expect(await kv.incr("gen")).toBe(2);
    await kv.setMany([
      { key: "hl:x:1", value: "a", ttlSeconds: 60 },
      { key: "hl:x:2", value: "b" },
      { key: "hl:y:1", value: "c" },
    ]);
    expect((await kv.keys("hl:x:")).sort()).toEqual(["hl:x:1", "hl:x:2"]);
    await kv.del("hl:x:1", "hl:x:2");
    expect(await kv.keys("hl:x:")).toEqual([]);
    await kv.close();
  });

  it("delivers published messages to subscribers, asynchronously", async () => {
    const kv = new MemoryStore();
    const got: string[] = [];
    const unsubscribe = await kv.subscribe("ch", (m) => got.push(m));
    expect(await kv.publish("ch", "one")).toBe(1);
    expect(got).toEqual([]);
    await new Promise((r) => setImmediate(r));
    expect(got).toEqual(["one"]);
    await unsubscribe();
    expect(await kv.publish("ch", "two")).toBe(0);
    await kv.close();
  });

  it("keeps persisted prefixes across restarts, and nothing else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hl-kv-"));
    const file = join(dir, "sessions.json");
    try {
      const first = new MemoryStore({ persist: { file, prefixes: ["hl:session:"] } });
      await first.set("hl:session:abc", "{}", 3600);
      await first.set("hl:search:x", "cached", 3600);
      await first.close();

      const second = new MemoryStore({ persist: { file, prefixes: ["hl:session:"] } });
      expect(await second.get("hl:session:abc")).toBe("{}");
      expect(await second.get("hl:search:x")).toBeNull();
      await second.del("hl:session:abc");
      await second.close();

      const third = new MemoryStore({ persist: { file, prefixes: ["hl:session:"] } });
      expect(await third.get("hl:session:abc")).toBeNull();
      await third.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
