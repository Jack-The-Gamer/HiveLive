import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { UpdateStatusView } from "@hivelive/shared";
import { RELEASE_PUBLIC_KEY } from "../src/lib/release-key.js";
import { checkedSums, type UpdateInstaller } from "../src/services/update-service.js";
import { createTestContext, type TestContext } from "./helpers.js";

/** A stand-in for GitHub's "latest release" endpoint. */
let release: { status: number; body: object } = { status: 200, body: {} };
const requests: Array<{ url: string; headers: IncomingHttpHeaders }> = [];
const github = createServer((req, res) => {
  requests.push({ url: req.url ?? "", headers: req.headers });
  res.writeHead(release.status, { "Content-Type": "application/json" }).end(JSON.stringify(release.body));
});

let ctx: TestContext;
let admin: { hl_session: string };

beforeAll(async () => {
  await new Promise<void>((r) => github.listen(0, "127.0.0.1", r));
  ctx = await createTestContext({
    env: {
      UPDATE_CHECK: "true",
      UPDATE_CHECK_API: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
      UPDATE_CHECK_REPO: "someone/hivelive-fork",
      HIVELIVE_VERSION: "1.2.0",
    },
  });
});
afterAll(async () => {
  await ctx.close();
  github.close();
});
beforeEach(async () => {
  await ctx.reset();
  requests.length = 0;
  release = { status: 200, body: { tag_name: "v1.3.0", html_url: "https://github.com/someone/hivelive-fork/releases/tag/v1.3.0", published_at: "2026-11-20T10:00:00Z" } };
  admin = await ctx.signIn("ADMIN");
});

const get = (cookies = admin) => ctx.app.inject({ method: "GET", url: "/api/v1/settings/updates", cookies });

describe("update check", () => {
  it("tells admins about a newer release, asking GitHub at most once a day and sending nothing about the server", async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      current: "1.2.0",
      enabled: true,
      disabledByServer: false,
      newer: true,
      latest: { version: "1.3.0", url: "https://github.com/someone/hivelive-fork/releases/tag/v1.3.0", publishedAt: "2026-11-20T10:00:00Z" },
      error: null,
    } satisfies Partial<UpdateStatusView>);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("/repos/someone/hivelive-fork/releases/latest");
    // Only what GitHub needs: no cookies, ids or version.
    expect(requests[0]!.headers["user-agent"]).toBe("HiveLive");
    expect(JSON.stringify(requests[0]!.headers)).not.toMatch(/1\.2\.0|hl_session/);

    await get();
    expect(requests).toHaveLength(1);
    // "Check now" asks again.
    release.body = { ...release.body, tag_name: "v1.2.0" };
    const now = await ctx.app.inject({ method: "POST", url: "/api/v1/settings/updates/check", cookies: admin });
    expect(now.json()).toMatchObject({ newer: false, latest: { version: "1.2.0" } });
    expect(requests).toHaveLength(2);
  });

  it("copes with no releases yet, and with GitHub failing", async () => {
    release = { status: 404, body: { message: "Not Found" } };
    expect((await get()).json()).toMatchObject({ latest: null, newer: false, error: null });
    release = { status: 503, body: {} };
    const failed = (await ctx.app.inject({ method: "POST", url: "/api/v1/settings/updates/check", cookies: admin })).json() as UpdateStatusView;
    expect(failed).toMatchObject({ latest: null, newer: false });
    expect(failed.error).toMatch(/HTTP 503/);
  });

  it("can be switched off by an admin, and then never asks", async () => {
    const off = await ctx.app.inject({ method: "PUT", url: "/api/v1/settings/updates", cookies: admin, payload: { enabled: false } });
    expect(off.json()).toMatchObject({ enabled: false, latest: null, newer: false });
    await get();
    expect(requests).toHaveLength(0);
    const member = await ctx.signIn("MEMBER");
    expect((await get(member)).statusCode).toBe(403);
  });

  it("stays off when the server says so (UPDATE_CHECK=false)", async () => {
    const locked = await createTestContext({ env: { UPDATE_CHECK: "false", HIVELIVE_VERSION: "1.2.0" } });
    try {
      const who = await locked.signIn("ADMIN", "admin-locked");
      const res = await locked.app.inject({ method: "GET", url: "/api/v1/settings/updates", cookies: who });
      expect(res.json()).toMatchObject({ enabled: false, disabledByServer: true, current: "1.2.0" });
      expect(requests).toHaveLength(0);
    } finally {
      await locked.close();
    }
  });
});

describe("installing an update (addendum 4)", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicRaw = publicKey.export({ format: "jwk" }).x!;
  const build = Buffer.from("pretend this is HiveLive 1.3.0 for this machine");
  const assetName = "hivelive-1.3.0-test-x64.zip";
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

  /** What the mock release serves: name → body. */
  let files: Record<string, Buffer> = {};
  const serve = (sums: string, key = privateKey) => {
    const sumsBuf = Buffer.from(sums);
    files = { [assetName]: build, SHA256SUMS: sumsBuf, "SHA256SUMS.sig": Buffer.from(`${sign(null, sumsBuf, key).toString("base64")}\n`) };
  };

  const applied: Array<{ file: string; version: string; body: string }> = [];
  const installer: UpdateInstaller = {
    kind: "portable",
    assetName: (v) => `hivelive-${v}-test-x64.zip`,
    manual: () => null,
    apply: async (file, version) => void applied.push({ file, version, body: readFileSync(file, "utf8") }),
  };

  let server: Server;
  let base: string;
  let dataDir: string;
  let app: TestContext;
  let who: { hl_session: string };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? "";
      if (url === "/repos/someone/hivelive-fork/releases/latest") {
        return res.end(JSON.stringify({ tag_name: "v1.3.0", html_url: "https://github.com/someone/hivelive-fork/releases/tag/v1.3.0" }));
      }
      if (url === "/repos/someone/hivelive-fork/releases/tags/v1.3.0") {
        return res.end(JSON.stringify({ assets: Object.keys(files).map((name) => ({ name, browser_download_url: `${base}/download/${name}` })) }));
      }
      const file = files[decodeURIComponent(url.replace(/^\/download\//, ""))];
      if (file) return res.writeHead(200, { "Content-Length": file.length }).end(file);
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    dataDir = mkdtempSync(join(tmpdir(), "hl-updates-"));
    app = await createTestContext({
      updateInstaller: installer,
      env: {
        UPDATE_CHECK: "true",
        UPDATE_CHECK_API: base,
        UPDATE_CHECK_REPO: "someone/hivelive-fork",
        UPDATE_PUBLIC_KEY: publicRaw,
        HIVELIVE_VERSION: "1.2.0",
        DATA_DIR: dataDir,
      },
    });
  });
  afterAll(async () => {
    await app.close();
    server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await app.reset();
    applied.length = 0;
    serve(`${sha(build)}  ${assetName}\n${"0".repeat(64)}  something-else.deb\n`);
    who = await app.signIn("ADMIN");
  });

  const status = async () => (await app.app.inject({ method: "GET", url: "/api/v1/settings/updates", cookies: who })).json() as UpdateStatusView;
  const install = (version: string) => app.app.inject({ method: "POST", url: "/api/v1/settings/updates/install", cookies: who, payload: { version } });
  /** Polls the status until the install has left "downloading". */
  const settled = async () => {
    for (let i = 0; i < 100; i++) {
      const s = await status();
      if (s.install.state !== "downloading") return s;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("still downloading");
  };

  it("refuses checksums signed by another key, a file that doesn't match them, and a file they don't list", async () => {
    serve(`${sha(build)}  ${assetName}\n`, generateKeyPairSync("ed25519").privateKey);
    await install("1.3.0");
    let s = await settled();
    expect(s.install.state).toBe("failed");
    expect(s.install.error).toMatch(/isn't signed by HiveLive's release key/);

    serve(`${sha(Buffer.from("a different build"))}  ${assetName}\n`);
    await install("1.3.0");
    s = await settled();
    expect(s.install.error).toMatch(/doesn't match the signed checksum/);
    expect(existsSync(join(dataDir, "updates", assetName))).toBe(false);

    serve(`${"0".repeat(64)}  something-else.deb\n`);
    await install("1.3.0");
    expect((await settled()).install.error).toMatch(/doesn't list hivelive-1\.3\.0-test-x64\.zip/);
    expect(applied).toHaveLength(0);
  });

  it("only installs the newer release the admin was shown, and only for admins", async () => {
    const res = await install("1.4.0");
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("NOT_LATEST");
    const member = await app.signIn("MEMBER");
    const asMember = await app.app.inject({ method: "POST", url: "/api/v1/settings/updates/install", cookies: member, payload: { version: "1.3.0" } });
    expect(asMember.statusCode).toBe(403);
  });

  // Last: the installer leaves it "installing" (HiveLive would be restarting).
  it("downloads the release file, checks it against the signed checksums, and hands it to the installer", async () => {
    expect((await status()).install).toMatchObject({ kind: "portable", canInstall: true, manual: null });
    const res = await install("1.3.0");
    expect(res.statusCode).toBe(200);
    expect(res.json().install).toMatchObject({ state: "downloading", version: "1.3.0" });
    expect((await settled()).install).toMatchObject({ state: "installing", version: "1.3.0", error: null });
    expect(applied).toEqual([{ file: join(dataDir, "updates", assetName), version: "1.3.0", body: build.toString() }]);
    // Only one at a time.
    expect((await install("1.3.0")).statusCode).toBe(409);
  });
});

describe("installs that can't update themselves", () => {
  it("say how to update instead, and so does a build without a release key", async () => {
    const plain = await createTestContext({ env: { UPDATE_CHECK: "false", HIVELIVE_VERSION: "1.2.0" } });
    const keyless = await createTestContext({
      env: { UPDATE_CHECK: "false", HIVELIVE_VERSION: "1.2.0", UPDATE_PUBLIC_KEY: "" },
      updateInstaller: { kind: "portable", assetName: () => "x.zip", manual: () => null, apply: async () => {} },
    });
    try {
      const a = await plain.signIn("ADMIN", "admin-plain");
      const viewA = (await plain.app.inject({ method: "GET", url: "/api/v1/settings/updates", cookies: a })).json() as UpdateStatusView;
      expect(viewA.install).toMatchObject({ kind: "source", canInstall: false });
      expect(viewA.install.manual).toMatch(/can't update itself/);

      const b = await keyless.signIn("ADMIN", "admin-keyless");
      const viewB = (await keyless.app.inject({ method: "GET", url: "/api/v1/settings/updates", cookies: b })).json() as UpdateStatusView;
      // Until the release key is made, RELEASE_PUBLIC_KEY is empty.
      if (!RELEASE_PUBLIC_KEY) {
        expect(viewB.install).toMatchObject({ kind: "portable", canInstall: false });
        expect(viewB.install.manual).toMatch(/no release signing key/);
      } else {
        expect(viewB.install).toMatchObject({ kind: "portable", canInstall: true });
      }
    } finally {
      await plain.close();
      await keyless.close();
    }
  });
});

describe("signed checksums", () => {
  it("reads sha256sum's format once the signature checks out", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const key = publicKey.export({ format: "jwk" }).x!;
    const sums = Buffer.from(`${"a".repeat(64)}  one.zip\r\n${"B".repeat(64)} *two.tar.gz\nnot a line\n`);
    const signature = Buffer.from(sign(null, sums, privateKey).toString("base64"));
    expect([...checkedSums(sums, signature, key)]).toEqual([
      ["one.zip", "a".repeat(64)],
      ["two.tar.gz", "b".repeat(64)],
    ]);
    expect(() => checkedSums(Buffer.concat([sums, Buffer.from("x")]), signature, key)).toThrow(/isn't signed/);
  });
});
