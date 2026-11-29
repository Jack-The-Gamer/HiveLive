import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { NotificationPluginView, PluginInstallResult, PluginView, SearchResponse } from "@hivelive/shared";
import { createTestContext, type TestContext } from "./helpers.js";
import { startMockTorznab } from "./mock-torznab.js";

const examples = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "examples", "plugins");
const pluginsDir = mkdtempSync(join(tmpdir(), "hl-api-plugins-"));
const HASH = "a".repeat(40);

let ctx: TestContext;
let admin: { hl_session: string };
let torznab: Awaited<ReturnType<typeof startMockTorznab>>;
const gotifyRequests: Array<{ path: string; key: string | undefined; body: string }> = [];
const gotify = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    gotifyRequests.push({ path: req.url ?? "", key: req.headers["x-gotify-key"] as string | undefined, body });
    res.writeHead(req.headers["x-gotify-key"] === "good-token" ? 200 : 401).end("{}");
  });
});
let gotifyUrl: string;

beforeAll(async () => {
  cpSync(examples, pluginsDir, { recursive: true });
  // A misbehaving indexer plugin, to see it switched off.
  mkdirSync(join(pluginsDir, "junk"));
  writeFileSync(join(pluginsDir, "junk", "manifest.json"), JSON.stringify({ id: "junk", name: "Junk", kind: "indexer", version: "1.0.0", needsApiKey: false }));
  writeFileSync(join(pluginsDir, "junk", "index.js"), `module.exports = { async testConnection() {}, async search() { return [{ nope: true }]; } };`);

  torznab = await startMockTorznab({ "plugin-key": [{ title: "Sintel 2010 1080p", infoHash: HASH, seeders: 9, sizeBytes: 1e9, magnet: true }] });
  await new Promise<void>((r) => gotify.listen(0, "127.0.0.1", r));
  gotifyUrl = `http://127.0.0.1:${(gotify.address() as AddressInfo).port}`;
  ctx = await createTestContext({ env: { PLUGINS_DIR: pluginsDir, WEBHOOK_ALLOW_LOCALHOST: "true" } });
});
afterAll(async () => {
  await ctx.close();
  await torznab.close();
  gotify.close();
  rmSync(pluginsDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await ctx.reset();
  await ctx.prisma.plugin.deleteMany();
  gotifyRequests.length = 0;
  admin = await ctx.signIn("ADMIN");
});

const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, cookies = admin) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, cookies, ...(payload ? { payload } : {}) });
const enable = (id: string) => req("PUT", `/settings/plugins/${id}`, { enabled: true });

describe("Settings → Plugins", () => {
  it("lists installed plugins, off at first, and is for admins only", async () => {
    const res = await req("GET", "/settings/plugins");
    expect(res.statusCode).toBe(200);
    const { dir, plugins } = res.json() as { dir: string; plugins: PluginView[] };
    expect(dir).toBe(pluginsDir);
    expect(plugins.map((p) => [p.id, p.kind, p.status])).toEqual([
      ["gotify", "notification", "disabled"],
      ["junk", "indexer", "disabled"],
      ["torznab-search", "indexer", "disabled"],
    ]);
    const member = await ctx.signIn("MEMBER");
    expect((await req("GET", "/settings/plugins", undefined, member)).statusCode).toBe(403);
    expect((await enable("nope")).statusCode).toBe(422);
  });
});

describe("indexer plugins", () => {
  it("search through a plugin like any other indexer", async () => {
    const indexer = { name: "Via plugin", type: "plugin:torznab-search", baseUrl: torznab.url, apiKey: "plugin-key" };
    expect((await req("POST", "/settings/indexers", indexer)).statusCode).toBe(422); // not enabled yet

    expect((await enable("torznab-search")).json()).toMatchObject({ status: "ready", enabled: true });
    expect((await req("POST", "/settings/indexers/test", indexer)).json()).toMatchObject({ ok: true });
    const created = await req("POST", "/settings/indexers", indexer);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ type: "plugin:torznab-search" });

    const search = (await req("GET", "/search?q=sintel")).json() as SearchResponse;
    expect(search.indexers).toEqual([expect.objectContaining({ name: "Via plugin", ok: true, resultCount: 1 })]);
    expect(search.results[0]).toMatchObject({ title: "Sintel 2010 1080p", infoHash: HASH, seeders: 9, quality: "1080p" });
    expect(search.results[0]!.magnetUri).toContain(HASH);

    // A wrong key comes back as the indexer's error; the plugin stays on.
    expect((await req("POST", "/settings/indexers/test", { ...indexer, apiKey: "wrong" })).json().error.message).toMatch(/Invalid API Key/);
    expect(((await req("GET", "/settings/plugins")).json() as { plugins: PluginView[] }).plugins.find((p) => p.id === "torznab-search")!.status).toBe("ready");
  });

  it("switches off a plugin that returns results HiveLive can't read", async () => {
    await enable("junk");
    expect((await req("POST", "/settings/indexers", { name: "Junk", type: "plugin:junk", baseUrl: "https://junk.example" })).statusCode).toBe(201);
    const search = (await req("GET", "/search?q=anything")).json() as SearchResponse;
    expect(search.indexers[0]).toMatchObject({ ok: false, error: expect.stringMatching(/Plugin switched off: search\(\) returned a result/) });
    const junk = ((await req("GET", "/settings/plugins")).json() as { plugins: PluginView[] }).plugins.find((p) => p.id === "junk")!;
    expect(junk).toMatchObject({ status: "error", enabled: false, error: expect.stringMatching(/guid/) });
  });
});

describe("notification plugins", () => {
  it("lets any user send their notifications through an enabled plugin", async () => {
    const member = await ctx.signIn("MEMBER");
    expect((await req("GET", "/notifications/plugins", undefined, member)).json()).toEqual([]);
    await enable("gotify");
    const listed = (await req("GET", "/notifications/plugins", undefined, member)).json() as NotificationPluginView[];
    expect(listed).toEqual([expect.objectContaining({ id: "gotify", name: "Gotify", configFields: expect.arrayContaining([expect.objectContaining({ key: "token", type: "secret" })]) })]);

    const missing = await req("PUT", "/notifications/settings", { type: "plugin:gotify", config: { server: gotifyUrl } }, member);
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.message).toBe("Fill in Application token");

    const bad = await req("PUT", "/notifications/settings", { type: "plugin:gotify", config: { server: gotifyUrl, token: "bad-token" } }, member);
    expect(bad.json().error.message).toBe("Gotify rejected the application token");

    const saved = await req("PUT", "/notifications/settings", { type: "plugin:gotify", config: { server: gotifyUrl, token: "good-token", priority: "8" } }, member);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ webhook: { type: "plugin:gotify", host: "Gotify" } });
    const sent = gotifyRequests.at(-1)!;
    expect(sent).toMatchObject({ path: "/message", key: "good-token" });
    expect(JSON.parse(sent.body)).toMatchObject({ title: "HiveLive is connected", priority: 8 });
    const row = await ctx.prisma.notificationSettings.findFirstOrThrow();
    expect(row.webhookUrlEnc).not.toContain("good-token"); // stored encrypted
  });
});

describe("installing from the browser", () => {
  const upload = (body: Uint8Array | Buffer, contentType = "application/zip") =>
    ctx.app.inject({ method: "POST", url: "/api/v1/settings/plugins", cookies: admin, headers: { "content-type": contentType }, payload: Buffer.from(body) });
  const pluginZip = (version: string) =>
    zipSync({
      "uploaded-echo/manifest.json": strToU8(JSON.stringify({ id: "uploaded-echo", name: "Uploaded echo", kind: "indexer", version, needsApiKey: false })),
      "uploaded-echo/index.js": readFileSync(join(examples, "torznab-search", "index.js")),
    });

  it("installs, updates and removes a plugin", async () => {
    const first = await upload(pluginZip("1.0.0"));
    expect(first.statusCode).toBe(201);
    expect(first.json() as PluginInstallResult).toMatchObject({ updated: false, switchedOff: false, plugin: { id: "uploaded-echo", status: "disabled" } });
    expect(existsSync(join(pluginsDir, "uploaded-echo", "index.js"))).toBe(true);
    expect((await enable("uploaded-echo")).statusCode).toBe(200);

    const second = await upload(pluginZip("1.0.1"));
    expect(second.statusCode).toBe(200);
    expect(second.json() as PluginInstallResult).toMatchObject({ updated: true, switchedOff: false, plugin: { version: "1.0.1", enabled: true, status: "ready" } });

    const indexer = await ctx.prisma.indexerConfig.create({ data: { name: "Uploaded", type: "plugin:uploaded-echo", baseUrl: "http://example.test", apiKeyEnc: "x" } });
    const inUse = await ctx.app.inject({ method: "DELETE", url: "/api/v1/settings/plugins/uploaded-echo", cookies: admin });
    expect(inUse.statusCode).toBe(409);
    expect(inUse.json().error.message).toMatch(/"Uploaded" uses this plugin/);

    await ctx.prisma.indexerConfig.delete({ where: { id: indexer.id } });
    expect((await ctx.app.inject({ method: "DELETE", url: "/api/v1/settings/plugins/uploaded-echo", cookies: admin })).statusCode).toBe(204);
    expect(existsSync(join(pluginsDir, "uploaded-echo"))).toBe(false);
    const { plugins } = (await req("GET", "/settings/plugins")).json() as { plugins: PluginView[] };
    expect(plugins.map((p) => p.id)).not.toContain("uploaded-echo");
    expect((await ctx.app.inject({ method: "DELETE", url: "/api/v1/settings/plugins/uploaded-echo", cookies: admin })).statusCode).toBe(404);
  });

  it("refuses what isn't a plugin, and is for admins only", async () => {
    const junk = await upload(Buffer.from("not a zip"));
    expect(junk.statusCode).toBe(422);
    expect(junk.json().error).toMatchObject({ code: "BAD_PLUGIN", message: "That isn't a valid .zip file." });
    expect((await upload(zipSync({ "run.sh": strToU8("rm -rf /") }))).json().error.message).toMatch(/only contain .js, .json/);
    expect((await upload(Buffer.alloc(3 * 1024 * 1024))).statusCode).toBe(413);
    expect((await upload(Buffer.from("{}"), "application/json")).statusCode).toBe(415);

    const member = await ctx.signIn("MEMBER");
    const asMember = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/settings/plugins",
      cookies: member,
      headers: { "content-type": "application/zip" },
      payload: Buffer.from(pluginZip("1.0.0")),
    });
    expect(asMember.statusCode).toBe(403);
    expect(existsSync(join(pluginsDir, "uploaded-echo"))).toBe(false);
  });
});
