import { createServer, type Server as HttpServer } from "node:http";
import type { Server } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { applyUpdate, PREVIOUS } from "../src/apply-update.js";
import { backupDatabaseBeforeUpgrade } from "../src/backup.js";
import { controlPath, listenForStop } from "../src/control.js";
import { createUpdater, detectInstall } from "../src/updater.js";

const root = mkdtempSync(join(tmpdir(), "hl-updater-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const folder = () => {
  const dir = join(root, `f${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** A packaged build's folder: the marker, app/ and a node stand-in. */
function fakeBuild(version: string, extra: Record<string, string> = {}): string {
  const dir = folder();
  writeFileSync(join(dir, "hivelive-package.json"), JSON.stringify({ version, os: "linux", arch: "x64" }));
  mkdirSync(join(dir, "app", "src"), { recursive: true });
  writeFileSync(join(dir, "app", "src", "main.js"), `// ${version}`);
  writeFileSync(join(dir, "node"), `node for ${version}`);
  for (const [name, body] of Object.entries(extra)) writeFileSync(join(dir, name), body);
  return dir;
}

describe("which kind of install this is", () => {
  it("tells installers, portable folders, Docker and checkouts apart", () => {
    expect(detectInstall(null, "linux", {}).kind).toBe("source");
    expect(detectInstall(null, "linux", { HIVELIVE_INSTALL: "docker" }).kind).toBe("docker");
    expect(detectInstall("/opt/hivelive", "linux", {}).kind).toBe("deb");
    expect(detectInstall("/Applications/HiveLive.app/Contents/Resources/hivelive", "darwin", {}).kind).toBe("macos-app");
    const portable = fakeBuild("1.0.0");
    expect(detectInstall(portable, "win32", {})).toMatchObject({ kind: "portable", os: "linux", arch: "x64" });
    writeFileSync(join(portable, "unins000.exe"), "");
    expect(detectInstall(portable, "win32", {}).kind).toBe("windows-installer");
  });

  it("names the release file that updates it, or says how to update instead", () => {
    const log = () => {};
    const home = fakeBuild("1.0.0");
    const portable = createUpdater({ install: { kind: "portable", home, os: "windows", arch: "x64" }, dataDir: folder(), env: {}, log });
    expect(portable.assetName("1.2.0")).toBe("hivelive-1.2.0-windows-x64.zip");
    expect(portable.manual("1.2.0")).toBeNull();
    const linux = createUpdater({ install: { kind: "portable", home, os: "linux", arch: "arm64" }, dataDir: folder(), env: {}, log });
    expect(linux.assetName("1.2.0")).toBe("hivelive-1.2.0-linux-arm64.tar.gz");
    const setup = createUpdater({ install: { kind: "windows-installer", home, os: "windows", arch: "x64" }, dataDir: folder(), env: {}, log });
    expect(setup.assetName("1.2.0")).toBe("hivelive-1.2.0-windows-x64-setup.exe");

    const deb = createUpdater({ install: { kind: "deb", home: "/opt/hivelive", os: "linux", arch: "x64" }, dataDir: folder(), env: {}, log });
    expect(deb.assetName("1.2.0")).toBeNull();
    expect(deb.manual("1.2.0")).toContain("sudo apt install ./hivelive_1.2.0_amd64.deb");
    const docker = createUpdater({ install: { kind: "docker", home: null, os: "linux", arch: "x64" }, dataDir: folder(), env: {}, log });
    expect(docker.manual("1.2.0")).toContain("docker compose pull");
  });
});

describe("--apply-update", () => {
  /** A stand-in for the running HiveLive: its stop pipe, and a health address that answers while `up`. */
  async function fakeRunning(dataDir: string) {
    const state = { up: false, stops: 0, healthy: true };
    let control: Server | null = null;
    const listen = async () => {
      control = await listenForStop(controlPath(dataDir), () => {
        state.stops++;
        state.up = false;
        control?.close();
        control = null;
      });
    };
    const health: HttpServer = createServer((_req, res) => res.writeHead(state.up && state.healthy ? 200 : 503).end());
    await new Promise<void>((r) => health.listen(0, "127.0.0.1", r));
    await listen();
    state.up = true;
    return {
      state,
      url: `http://127.0.0.1:${(health.address() as AddressInfo).port}`,
      /** What --background would do: start the HiveLive in that folder. */
      start: async () => {
        await listen();
        state.up = true;
      },
      close: () => {
        health.close();
        control?.close();
      },
    };
  }

  it("stops the installed HiveLive, swaps in the new files, and starts it", async () => {
    const dataDir = folder();
    const target = fakeBuild("1.0.0", { "keep-me.txt": "not part of a build" });
    const source = fakeBuild("1.1.0");
    const running = await fakeRunning(dataDir);
    try {
      const result = await applyUpdate({ source, target, control: controlPath(dataDir), health: running.url, log: () => {}, env: {}, start: running.start });
      expect(result).toBe("updated");
      expect(running.state.stops).toBe(1);
      expect(JSON.parse(readFileSync(join(target, "hivelive-package.json"), "utf8")).version).toBe("1.1.0");
      expect(readFileSync(join(target, "app", "src", "main.js"), "utf8")).toBe("// 1.1.0");
      expect(readFileSync(join(target, "keep-me.txt"), "utf8")).toBe("not part of a build");
      expect(existsSync(join(target, PREVIOUS))).toBe(false);
    } finally {
      running.close();
    }
  });

  it("puts the old version back if the new one doesn't answer", async () => {
    const dataDir = folder();
    const target = fakeBuild("1.0.0");
    const source = fakeBuild("1.1.0");
    const running = await fakeRunning(dataDir);
    running.state.healthy = false;
    const starts: string[] = [];
    try {
      const result = await applyUpdate({
        source,
        target,
        control: controlPath(dataDir),
        health: running.url,
        log: () => {},
        env: {},
        startTimeoutMs: 1500,
        start: async (dir) => {
          starts.push(readFileSync(join(dir, "app", "src", "main.js"), "utf8"));
          await running.start();
        },
      });
      expect(result).toBe("restored");
      // Started the new files, stopped them, then started the old ones.
      expect(starts).toEqual(["// 1.1.0", "// 1.0.0"]);
      expect(running.state.stops).toBe(2);
      expect(JSON.parse(readFileSync(join(target, "hivelive-package.json"), "utf8")).version).toBe("1.0.0");
      expect(existsSync(join(target, PREVIOUS))).toBe(false);
    } finally {
      running.close();
    }
  });

  it("refuses folders that aren't HiveLive builds", async () => {
    const opts = { control: controlPath(folder()), health: "http://127.0.0.1:9", log: () => {}, env: {} };
    await expect(applyUpdate({ ...opts, source: fakeBuild("1.1.0"), target: folder() })).rejects.toThrow(/must be HiveLive builds/);
  });
});

describe("copying the database before an upgrade", () => {
  const db = (dataDir: string) => {
    const dir = join(dataDir, "db");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "PG_VERSION"), "17");
    return dir;
  };
  const log = () => {};

  it("copies it when the version changes, and keeps the newest two copies", () => {
    const dataDir = folder();
    const dbDir = db(dataDir);
    // First start on this data folder with this feature: a database exists, so it's copied.
    backupDatabaseBeforeUpgrade({ dataDir, dbDir, version: "1.0.0", log })();
    expect(readFileSync(join(dataDir, "backups", "db-before-1.0.0", "PG_VERSION"), "utf8")).toBe("17");
    expect(readFileSync(join(dataDir, "last-version"), "utf8").trim()).toBe("1.0.0");

    // Same version again: nothing.
    writeFileSync(join(dbDir, "PG_VERSION"), "changed");
    backupDatabaseBeforeUpgrade({ dataDir, dbDir, version: "1.0.0", log })();
    expect(readFileSync(join(dataDir, "backups", "db-before-1.0.0", "PG_VERSION"), "utf8")).toBe("17");

    const past = Date.now() / 1000 - 3600;
    utimesSync(join(dataDir, "backups", "db-before-1.0.0"), past, past);
    backupDatabaseBeforeUpgrade({ dataDir, dbDir, version: "1.1.0", log })();
    backupDatabaseBeforeUpgrade({ dataDir, dbDir, version: "1.2.0", log })();
    expect(existsSync(join(dataDir, "backups", "db-before-1.0.0"))).toBe(false);
    expect(existsSync(join(dataDir, "backups", "db-before-1.1.0"))).toBe(true);
    expect(readFileSync(join(dataDir, "backups", "db-before-1.2.0", "PG_VERSION"), "utf8")).toBe("changed");
  });

  it("records the version only once it's called (after migrating), and skips a new install", () => {
    const dataDir = folder();
    const done = backupDatabaseBeforeUpgrade({ dataDir, dbDir: join(dataDir, "db"), version: "1.0.0", log });
    expect(existsSync(join(dataDir, "backups"))).toBe(false);
    expect(existsSync(join(dataDir, "last-version"))).toBe(false);
    done();
    expect(readFileSync(join(dataDir, "last-version"), "utf8").trim()).toBe("1.0.0");
  });
});
