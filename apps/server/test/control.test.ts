import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { backgroundLog, controlPath, listenForStop, requestStop, startDetached } from "../src/control.js";

const root = mkdtempSync(join(tmpdir(), "hl-control-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("starting and stopping an installed HiveLive", () => {
  it("has one stop pipe per data folder", () => {
    expect(controlPath("C:\\Users\\a\\AppData\\Local\\HiveLive", "win32")).toMatch(/^\\\\\.\\pipe\\hivelive-[0-9a-f]{16}$/);
    // Windows paths aren't case-sensitive.
    expect(controlPath("C:\\Data", "win32")).toBe(controlPath("c:\\data", "win32"));
    expect(controlPath("C:\\Data", "win32")).not.toBe(controlPath("D:\\Data", "win32"));
    expect(controlPath("/home/a/.local/share/hivelive", "linux")).toBe(join("/home/a/.local/share/hivelive", "control.sock"));
  });

  it("stops a running one cleanly, and says when none is running", async () => {
    const path = controlPath(join(root, "data"));
    expect(await requestStop(path)).toBe("not-running");

    let stops = 0;
    const server = await listenForStop(path, () => {
      stops++;
      // Shutting down takes a moment; the caller waits for the pipe to go.
      setTimeout(() => server!.close(), 300);
    });
    expect(server).not.toBeNull();
    // Only one HiveLive per data folder.
    expect(await listenForStop(path, () => {})).toBeNull();

    const started = Date.now();
    expect(await requestStop(path)).toBe("stopped");
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(stops).toBe(1);
    expect(await requestStop(path)).toBe("not-running");
  });

  it("starts the same command detached, without --background, logging to a file", async () => {
    const script = join(root, "echo-args.mjs");
    writeFileSync(script, "console.log(JSON.stringify(process.argv.slice(2)));");
    const log = backgroundLog(join(root, "bg"));
    expect(log).toBe(join(root, "bg", "logs", "hivelive.log"));
    expect(startDetached(log, [process.execPath, script, "--background", "--open"], [])).toBeGreaterThan(0);
    const end = Date.now() + 10_000;
    while (!(existsSync(log) && readFileSync(log, "utf8").includes("]")) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    expect(readFileSync(log, "utf8").trim()).toBe('["--open"]');
  });

  it("sets a big log aside", () => {
    const dir = join(root, "big");
    const log = backgroundLog(dir);
    writeFileSync(log, Buffer.alloc(11 * 1024 * 1024));
    expect(backgroundLog(dir)).toBe(log);
    expect(existsSync(log)).toBe(false);
    expect(existsSync(join(dir, "logs", "hivelive.old.log"))).toBe(true);
  });
});
