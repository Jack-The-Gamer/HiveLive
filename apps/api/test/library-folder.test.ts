import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AuthStatus, FolderCheck, FolderListing, LibraryFolderView } from "@hivelive/shared";
import { createTestContext, type TestContext } from "./helpers.js";

// First run (addendum 2, phase E): the first-run flag, the library folder, and the folder browser.

const root = mkdtempSync(join(tmpdir(), "hl-library-folder-"));
const defaultMedia = join(root, "default-media");
const downloadsRoot = join(root, "downloads");

let ctx: TestContext;
let admin: { hl_session: string };

beforeAll(async () => {
  ctx = await createTestContext({ mediaRoot: defaultMedia, env: { DOWNLOADS_ROOT: downloadsRoot } });
});
afterAll(async () => {
  await ctx.close();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(async () => {
  await ctx.reset();
  admin = await ctx.signIn("ADMIN");
});

const req = async (method: "GET" | "PUT" | "POST", url: string, payload?: object, cookies = admin) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, cookies, ...(payload ? { payload } : {}) });

describe("first run", () => {
  it("starts for the admin who sets HiveLive up, and stops once finished", async () => {
    await ctx.reset();
    const setup = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/setup",
      payload: { username: "owner", password: "a-long-password", acknowledgeResponsibility: true },
    });
    expect(setup.statusCode).toBe(201);
    const cookies = { hl_session: setup.cookies.find((c) => c.name === "hl_session")!.value };
    const status = async (c: { hl_session: string }) => (await req("GET", "/auth/status", undefined, c)).json() as AuthStatus;
    expect((await status(cookies)).firstRun).toBe(true);

    // Members never see it.
    expect((await status(await ctx.signIn("MEMBER", "member"))).firstRun).toBe(false);

    expect((await req("POST", "/settings/library/first-run/finish", undefined, cookies)).statusCode).toBe(204);
    expect((await status(cookies)).firstRun).toBe(false);
  });

  it("isn't shown on installs set up before it existed", async () => {
    expect(((await req("GET", "/auth/status")).json() as AuthStatus).firstRun).toBe(false);
  });
});

describe("library folder", () => {
  it("starts at the default, with the built-in client's download folder", async () => {
    expect((await req("GET", "/settings/library")).json()).toEqual({
      mediaRoot: defaultMedia,
      lockedBy: null,
      defaultMediaRoot: defaultMedia,
      previous: [],
      downloadsPath: downloadsRoot,
    } satisfies LibraryFolderView);
  });

  it("checks a folder before it's chosen", async () => {
    const check = async (mediaRoot: string) => (await req("POST", "/settings/library/check", { mediaRoot })).json() as FolderCheck;
    expect((await check("relative/folder")).problem).toMatch(/full folder path/);
    writeFileSync(join(root, "a-file.txt"), "x");
    expect((await check(join(root, "a-file.txt"))).problem).toMatch(/file, not a folder/);
    expect((await check(join(downloadsRoot, "inside"))).problem).toMatch(/apart from the downloads/);

    const fresh = await check(join(root, "new", "Media"));
    expect(fresh).toMatchObject({ problem: null, exists: false });
    // Everything here is on one drive: finished files can be linked, so downloads stay where they are.
    expect(fresh).toMatchObject({ sameDriveAsDownloads: true, suggestedDownloadsPath: null });
  });

  it("saves a new folder (creating it), remembers the old one, and moves downloads next to it when asked", async () => {
    const media = join(root, "Library", "Media");
    const downloads = join(root, "Library", "HiveLive Downloads");
    const res = await req("PUT", "/settings/library", { mediaRoot: media, downloadsPath: downloads });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ mediaRoot: media, previous: [defaultMedia], downloadsPath: downloads });
    expect(existsSync(media) && existsSync(downloads)).toBe(true);
    // New downloads go there; the built-in client is now saved with that folder.
    expect((await req("GET", "/settings/download-client")).json().client).toMatchObject({ type: "builtin", savePath: downloads });

    const bad = await req("PUT", "/settings/library", { mediaRoot: media, downloadsPath: join(media, "dl") });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.fields).toEqual({ downloadsPath: "Keep downloads apart from the library folder." });
    expect((await req("PUT", "/settings/library", { mediaRoot: "not/full" })).json().error.fields).toEqual({ mediaRoot: "Enter a full folder path." });
  });
});

describe("folder browser", () => {
  it("lists starting points, then one folder's subfolders (not hidden ones)", async () => {
    const start = (await req("GET", "/settings/library/folders")).json() as FolderListing;
    expect(start.path).toBeNull();
    expect(start.roots.map((r) => r.name)).toContain("Home");

    const dir = join(root, "browse");
    for (const name of ["Movies", "anime", ".hidden", "Series 10", "Series 9"]) mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, "file.mkv"), "x");
    const listing = (await req("GET", `/settings/library/folders?path=${encodeURIComponent(dir)}`)).json() as FolderListing;
    expect(listing).toMatchObject({ path: dir, parent: root, truncated: false });
    expect(listing.folders.map((f) => f.name)).toEqual(["anime", "Movies", "Series 9", "Series 10"]);
    expect(listing.folders[0]!.path).toBe(join(dir, "anime"));

    expect((await req("GET", "/settings/library/folders?path=relative")).statusCode).toBe(400);
    expect((await req("GET", `/settings/library/folders?path=${encodeURIComponent(join(root, "missing"))}`)).json().error.message).toMatch(/doesn't exist/);
  });

  it("creates a folder, refusing names that would leave the parent", async () => {
    const created = await req("POST", "/settings/library/folders", { parent: root, name: "My Media" });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ path: join(root, "My Media") });
    expect(existsSync(join(root, "My Media"))).toBe(true);
    // Again: already there is fine.
    expect((await req("POST", "/settings/library/folders", { parent: root, name: "My Media" })).statusCode).toBe(201);
    for (const name of ["..", "a/b", "a\\b", "C:x"]) {
      expect((await req("POST", "/settings/library/folders", { parent: root, name })).statusCode).toBe(400);
    }
  });

  it("is admin-only", async () => {
    const member = await ctx.signIn("MEMBER", "member");
    expect((await req("GET", "/settings/library/folders", undefined, member)).statusCode).toBe(403);
  });
});

describe("with MEDIA_ROOT set", () => {
  let locked: TestContext;
  beforeAll(async () => {
    locked = await createTestContext({ env: { MEDIA_ROOT: join(root, "fixed") } });
  });
  afterAll(() => locked.close());

  it("shows the folder as fixed and refuses to change it", async () => {
    await locked.reset();
    const cookies = await locked.signIn("ADMIN");
    const get = await locked.app.inject({ method: "GET", url: "/api/v1/settings/library", cookies });
    expect(get.json()).toMatchObject({ mediaRoot: join(root, "fixed"), lockedBy: "MEDIA_ROOT" });
    const put = await locked.app.inject({ method: "PUT", url: "/api/v1/settings/library", cookies, payload: { mediaRoot: join(root, "other") } });
    expect(put.statusCode).toBe(409);
  });
});
