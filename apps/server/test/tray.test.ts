import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { shouldShowTray, startTray, trayIconFile } from "../src/tray.js";

describe("tray icon", () => {
  it("shows on an installed Windows HiveLive, and nowhere else unless asked", () => {
    expect(shouldShowTray({ packaged: true, platform: "win32", env: {} })).toBe(true);
    expect(shouldShowTray({ packaged: false, platform: "win32", env: {} })).toBe(false);
    expect(shouldShowTray({ packaged: true, platform: "linux", env: {} })).toBe(false);
    expect(shouldShowTray({ packaged: true, platform: "darwin", env: {} })).toBe(false);
    expect(shouldShowTray({ packaged: true, platform: "win32", env: { HIVELIVE_TRAY: "0" } })).toBe(false);
    expect(shouldShowTray({ packaged: false, platform: "win32", env: { HIVELIVE_TRAY: "1" } })).toBe(true);
  });

  it("ships the amber-hexagon icon", () => {
    expect(existsSync(trayIconFile())).toBe(true);
  });

  it("puts the icon in the tray and takes it down again", async () => {
    if (process.platform !== "win32") return;
    let stops = 0;
    const tray = startTray({ url: "http://127.0.0.1:9", show: true, onStop: () => stops++ });
    expect(tray).not.toBeNull();
    await tray!.ready;
    tray!.close();
    await new Promise((r) => setTimeout(r, 400));
    expect(stops).toBe(0);
  }, 15000);
});
