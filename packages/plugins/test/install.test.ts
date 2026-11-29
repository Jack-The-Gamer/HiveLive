import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync, type Zippable } from "fflate";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryPluginStore, PluginError, PluginManager, PluginPackageError, readPluginPackage } from "../src/index.js";

const root = mkdtempSync(join(tmpdir(), "hl-plugin-install-"));
let dir: string;
let store: ReturnType<typeof memoryPluginStore>;
let manager: PluginManager;

beforeEach(() => {
  dir = mkdtempSync(join(root, "dir-"));
  store = memoryPluginStore();
  manager = new PluginManager({ dir, store, callTimeoutMs: 1500 });
});
afterEach(() => manager.close());
afterAll(() => rmSync(root, { recursive: true, force: true }));

const manifest = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ id: "echo", name: "Echo", kind: "indexer", version: "1.0.0", allowedHosts: ["api.example.com"], ...over });
const CODE = "module.exports = { async search() { return []; }, async test() { return { ok: true }; } };";

/** A zip from {path: text}. */
const zip = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])) as Zippable);

const rejects = (files: Record<string, string>, message: RegExp) => expect(() => readPluginPackage(zip(files))).toThrow(message);

describe("reading an uploaded plugin", () => {
  it("takes the manifest at the top or inside one folder, and skips zip clutter", () => {
    const flat = readPluginPackage(zip({ "manifest.json": manifest(), "index.js": CODE, "README.md": "hi" }));
    expect(flat.manifest.id).toBe("echo");
    expect([...flat.files.keys()].sort()).toEqual(["README.md", "index.js", "manifest.json"]);

    const nested = readPluginPackage(
      zip({ "echo-1.0/manifest.json": manifest(), "echo-1.0/index.js": CODE, "echo-1.0/LICENSE": "MIT", "__MACOSX/echo-1.0/._index.js": "x", ".DS_Store": "x" }),
    );
    expect([...nested.files.keys()].sort()).toEqual(["LICENSE", "index.js", "manifest.json"]);
  });

  it("refuses unsafe paths, other file types and missing pieces", () => {
    rejects({ "manifest.json": manifest(), "index.js": CODE, "../evil.js": "x" }, /path HiveLive won't unpack/);
    rejects({ "manifest.json": manifest(), "index.js": CODE, "/etc/evil.js": "x" }, /path HiveLive won't unpack/);
    rejects({ "manifest.json": manifest(), "index.js": CODE, "a\\b.js": "x" }, /path HiveLive won't unpack/);
    rejects({ "manifest.json": manifest(), "index.js": CODE, "run.sh": "x" }, /only contain .js, .json/);
    rejects({ "manifest.json": manifest(), "index.js": CODE, "native.node": "x" }, /only contain .js, .json/);
    rejects({ "index.js": CODE }, /No manifest.json/);
    rejects({ "a/manifest.json": manifest(), "a/index.js": CODE, "b/index.js": CODE }, /No manifest.json/);
    rejects({ "manifest.json": manifest() }, /entry file index.js isn't in the zip/);
    rejects({ "manifest.json": "{ nope", "index.js": CODE }, /isn't valid JSON/);
    rejects({ "manifest.json": manifest({ id: "Bad Id" }), "index.js": CODE }, /manifest.json: id/);
    expect(() => readPluginPackage(strToU8("not a zip"))).toThrow(PluginPackageError);
  });

  it("refuses too many files and too much data", () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}.txt`, "x"]));
    rejects({ "manifest.json": manifest(), "index.js": CODE, ...many }, /at most 50 files/);
    // Compresses to almost nothing, unpacks to 6 MB.
    rejects({ "manifest.json": manifest(), "index.js": CODE, "big.txt": "a".repeat(6 * 1024 * 1024) }, /too big once unpacked/);
  });
});

describe("installing", () => {
  it("installs switched off, then runs once switched on", async () => {
    const result = await manager.install(zip({ "echo/manifest.json": manifest(), "echo/index.js": CODE }));
    expect(result).toEqual({ id: "echo", updated: false, switchedOff: false });
    expect(readFileSync(join(dir, "echo", "index.js"), "utf8")).toBe(CODE);
    // Nothing left behind but the plugin itself.
    expect(readdirSync(dir)).toEqual(["echo"]);
    expect((await manager.list()).find((p) => p.id === "echo")).toMatchObject({ status: "disabled", version: "1.0.0" });

    await manager.setEnabled("echo", true);
    await expect(manager.call("echo", "search", [{}])).resolves.toEqual([]);
  });

  it("updates in place, keeping it on unless what it can reach changed", async () => {
    await manager.install(zip({ "manifest.json": manifest(), "index.js": CODE }));
    await manager.setEnabled("echo", true);

    const same = await manager.install(zip({ "manifest.json": manifest({ version: "1.1.0" }), "index.js": CODE.replace("[]", '["new"]') }));
    expect(same).toEqual({ id: "echo", updated: true, switchedOff: false });
    expect((await store.get("echo"))!.enabled).toBe(true);
    // The new code runs.
    await expect(manager.call("echo", "search", [{}])).resolves.toEqual(["new"]);

    const wider = await manager.install(zip({ "manifest.json": manifest({ version: "1.2.0", allowedHosts: ["api.example.com", "other.example"] }), "index.js": CODE }));
    expect(wider).toEqual({ id: "echo", updated: true, switchedOff: true });
    expect((await manager.list()).find((p) => p.id === "echo")).toMatchObject({ status: "disabled", version: "1.2.0" });
    expect(readdirSync(dir)).toEqual(["echo"]);
  });

  it("leaves nothing behind when a package is refused", async () => {
    await expect(manager.install(zip({ "manifest.json": manifest(), "index.js": CODE, "x.exe": "MZ" }))).rejects.toThrow(PluginPackageError);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("uninstalls: stops it and deletes its folder and record", async () => {
    await manager.install(zip({ "manifest.json": manifest(), "index.js": CODE }));
    await manager.setEnabled("echo", true);
    await manager.call("echo", "search", [{}]);
    await manager.uninstall("echo");
    expect(existsSync(join(dir, "echo"))).toBe(false);
    expect(await store.get("echo")).toBeNull();
    await expect(manager.call("echo", "search", [{}])).rejects.toThrow(/isn't installed/);
    await expect(manager.uninstall("echo")).rejects.toBeInstanceOf(PluginError);
    await expect(manager.uninstall("../escape")).rejects.toBeInstanceOf(PluginError);
    await expect(manager.uninstall(".incoming-x")).rejects.toBeInstanceOf(PluginError);
  });
});
