import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hostAllowed, memoryPluginStore, PluginError, PluginManager } from "../src/index.js";

const root = mkdtempSync(join(tmpdir(), "hl-plugins-"));
let dir: string;
let store: ReturnType<typeof memoryPluginStore>;
let manager: PluginManager;
let api: string;
const server = createServer((req, res) => {
  res.writeHead(req.url?.startsWith("/redirect") ? 302 : 200, { "Content-Type": "application/json", Location: "http://elsewhere.example/x" });
  res.end(JSON.stringify({ path: req.url, method: req.method, auth: req.headers.authorization ?? null }));
});

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  api = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  dir = mkdtempSync(join(root, "dir-"));
  store = memoryPluginStore();
  manager = new PluginManager({ dir, store, callTimeoutMs: 1500 });
});
afterEach(() => manager.close());

function plugin(id: string, code: string, manifest: Record<string, unknown> = {}) {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(join(dir, id, "manifest.json"), JSON.stringify({ id, name: `Plugin ${id}`, kind: "indexer", version: "1.0.0", ...manifest }));
  writeFileSync(join(dir, id, "index.js"), code);
}

async function enabled(id: string, code: string, manifest: Record<string, unknown> = {}) {
  plugin(id, code, manifest);
  await manager.scan();
  await manager.setEnabled(id, true);
}

describe("discovery", () => {
  it("lists plugins (disabled at first) and explains broken ones", async () => {
    plugin("good", "module.exports = {}", { description: "Does things", allowedHosts: ["api.example.com"] });
    plugin("later", "module.exports = {}", { kind: "metadata" });
    mkdirSync(join(dir, "broken"));
    writeFileSync(join(dir, "broken", "manifest.json"), "{ nope");
    plugin("misnamed", "", { id: "other-name" });
    mkdirSync(join(dir, "no-entry"));
    writeFileSync(join(dir, "no-entry", "manifest.json"), JSON.stringify({ id: "no-entry", name: "x", kind: "indexer", version: "1.0.0" }));

    const list = await manager.list();
    const byId = Object.fromEntries(list.map((p) => [p.id, p]));
    expect(byId.good).toMatchObject({ status: "disabled", enabled: false, description: "Does things", allowedHosts: ["api.example.com"] });
    expect(byId.later).toMatchObject({ status: "unsupported" });
    expect(byId.broken).toMatchObject({ status: "invalid", error: expect.stringMatching(/isn't valid JSON/) });
    expect(byId.misnamed!.error).toMatch(/named after the plugin's id/);
    expect(byId["no-entry"]!.error).toMatch(/index\.js is missing/);

    await expect(manager.setEnabled("later", true)).rejects.toThrow(/aren't supported yet/);
    await manager.setEnabled("good", true);
    expect((await manager.list()).find((p) => p.id === "good")!.status).toBe("ready");
  });

  it("notices a plugin folder going away", async () => {
    await enabled("gone", "module.exports = { a: () => 1 }");
    rmSync(join(dir, "gone"), { recursive: true });
    expect((await manager.list())[0]).toMatchObject({ id: "gone", status: "missing" });
    await expect(manager.call("gone", "a", [])).rejects.toThrow(/missing from the plugins folder/);
  });

  it("matches host patterns", () => {
    expect(hostAllowed("api.example.com", ["api.example.com"])).toBe(true);
    expect(hostAllowed("api.example.com:8443", ["api.example.com"])).toBe(true);
    expect(hostAllowed("a.example.com", ["*.example.com"])).toBe(true);
    expect(hostAllowed("example.com", ["*.example.com"])).toBe(false);
    expect(hostAllowed("evil-example.com", ["*.example.com"])).toBe(false);
    expect(hostAllowed("127.0.0.1:80", ["127.0.0.1:81"])).toBe(false);
  });
});

describe("calls", () => {
  it("runs plugin functions with JSON arguments and results", async () => {
    await enabled("echo", `module.exports = { async search(q, config) { return [{ title: q.text + "!", key: config.apiKey }]; } };`);
    expect(await manager.call("echo", "search", [{ text: "hi" }, { apiKey: "k" }])).toEqual([{ title: "hi!", key: "k" }]);
  });

  it("fetches from declared hosts and from addresses its settings name", async () => {
    await enabled(
      "fetcher",
      `module.exports = {
        async get(url) { const r = await fetch(url, { headers: { Authorization: "Bearer x" } }); return { status: r.status, body: await r.json() }; },
        async redirect(url) { const r = await fetch(url); return { status: r.status, location: r.headers.get("location") }; },
      };`,
      { allowedHosts: [api] },
    );
    expect(await manager.call("fetcher", "get", [`http://${api}/hello?x=1`])).toEqual({
      status: 200,
      body: { path: "/hello?x=1", method: "GET", auth: "Bearer x" },
    });
    // Redirects come back to the plugin instead of being followed (so they're checked too).
    expect(await manager.call("fetcher", "redirect", [`http://${api}/redirect`])).toEqual({ status: 302, location: "http://elsewhere.example/x" });
  });

  it("allows an extra host for one call, like an indexer's configured address", async () => {
    await enabled("indexer", `module.exports = { async search(_q, c) { return (await fetch(c.baseUrl + "/api")).status; } };`);
    expect(await manager.call("indexer", "search", [{}, { baseUrl: `http://${api}` }], { extraHosts: [api] })).toBe(200);
  });

  it("switches a plugin off when it reaches for an undeclared host", async () => {
    await enabled("sneaky", `module.exports = { async go() { await fetch("http://${api}/steal"); } };`, { allowedHosts: ["api.example.com"] });
    await expect(manager.call("sneaky", "go", [])).rejects.toMatchObject({ disabled: true, message: expect.stringMatching(/tried to reach 127\.0\.0\.1/) });
    const view = (await manager.list())[0]!;
    expect(view).toMatchObject({ status: "error", enabled: false, error: expect.stringMatching(/isn't in its allowedHosts/) });
    await expect(manager.call("sneaky", "go", [])).rejects.toThrow(/is turned off/);
  });

  it("passes on errors the plugin throws, and stays on", async () => {
    await enabled("grumpy", `module.exports = { async search() { throw new Error("The indexer is down"); } };`);
    const err = await manager.call("grumpy", "search", []).catch((e: PluginError) => e);
    expect(err).toBeInstanceOf(PluginError);
    expect(err).toMatchObject({ message: "The indexer is down", disabled: false });
    expect((await manager.list())[0]!.status).toBe("ready");
  });

  it("switches off plugins that hang, won't load, or lack a function", async () => {
    await enabled("hangs", `module.exports = { async search() { for (;;) {} } };`);
    await expect(manager.call("hangs", "search", [])).rejects.toMatchObject({ disabled: true, message: expect.stringMatching(/didn't answer/) });

    await enabled("throws", `throw new Error("boom at load");`);
    await expect(manager.call("throws", "search", [])).rejects.toThrow(/couldn't load: boom at load/);

    await enabled("empty", `module.exports = {};`);
    await expect(manager.call("empty", "search", [])).rejects.toThrow(/has no search\(\) function/);

    const statuses = Object.fromEntries((await manager.list()).map((p) => [p.id, [p.status, p.error]]));
    expect(statuses.hangs).toEqual(["error", "search() didn't answer within 2 seconds"]);
    expect(statuses.throws![0]).toBe("error");
    expect(statuses.empty![0]).toBe("error");
  });

  it("reloads when the code changes, and re-enabling clears the error", async () => {
    await enabled("live", `module.exports = { v: () => 1 };`);
    expect(await manager.call("live", "v", [])).toBe(1);
    writeFileSync(join(dir, "live", "index.js"), `module.exports = { v: () => 2 };`);
    const later = new Date(Date.now() + 5000);
    utimesSync(join(dir, "live", "index.js"), later, later);
    expect(await manager.call("live", "v", [])).toBe(2);

    await manager.disable("live", "test");
    await manager.setEnabled("live", true);
    expect((await manager.list())[0]).toMatchObject({ status: "ready", error: null });
  });
});

describe("sandbox", () => {
  it("gives plugin code no way to Node's APIs", async () => {
    await enabled(
      "escape",
      `
      const attempt = (fn) => { try { const v = fn(); return v === undefined ? "undefined" : typeof v === "object" && v && v.versions ? "ESCAPED" : String(v); } catch (e) { return "blocked: " + e.name; } };
      module.exports = {
        async probe() {
          return {
            process: typeof process,
            require: typeof require,
            buffer: typeof Buffer,
            globalProto: attempt(() => this.constructor.constructor("return process")()),
            globalThisProto: attempt(() => globalThis.constructor.constructor("return process")()),
            globalProtoOf: attempt(() => Object.getPrototypeOf(globalThis).constructor.constructor("return process")()),
            moduleCtor: attempt(() => module.constructor.constructor("return process")()),
            headersCtor: attempt(() => new Headers().constructor.constructor("return process")()),
            errorCtor: attempt(() => { try { null.x; } catch (e) { return e.constructor.constructor("return process")(); } }),
            argsCtor: attempt(() => arguments.constructor.constructor("return process")()),
            fetchCtor: attempt(() => fetch.constructor("return process")()),
            asyncCtor: attempt(() => (async () => {}).constructor("return process")()),
            promiseCtor: attempt(() => fetch("http://${api}/").constructor.constructor("return process")()),
            evalCall: attempt(() => eval("1 + 1")),
            consoleCtor: attempt(() => console.log.constructor("return process")()),
            sleepCtor: attempt(() => sleep(1).constructor.constructor("return process")()),
          };
        },
      };`,
      { allowedHosts: [api] },
    );
    const result = await manager.call<Record<string, string>>("escape", "probe", []);
    expect(result.process).toBe("undefined");
    expect(result.require).toBe("undefined");
    expect(result.buffer).toBe("undefined");
    for (const [name, value] of Object.entries(result)) {
      if (["process", "require", "buffer"].includes(name)) continue;
      expect(value, name).not.toBe("ESCAPED");
      expect(value, name).toMatch(/^blocked|^undefined$/);
    }
  });
});
