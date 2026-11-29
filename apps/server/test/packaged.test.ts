import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { applyDefaults, browserUrl, dataFolderDefaults, defaultDataDir, healthUrl, packagedDefaults } from "../src/packaged.js";

const root = mkdtempSync(join(tmpdir(), "hl-packaged-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("packaged builds", () => {
  it("keep data in each OS's usual per-user folder", () => {
    expect(defaultDataDir("win32", { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "C:\\Users\\a")).toBe(join("C:\\Users\\a\\AppData\\Local", "HiveLive"));
    expect(defaultDataDir("win32", {}, "C:\\Users\\a")).toBe(join("C:\\Users\\a", "AppData", "Local", "HiveLive"));
    expect(defaultDataDir("darwin", {}, "/Users/a")).toBe(join("/Users/a", "Library", "Application Support", "HiveLive"));
    expect(defaultDataDir("linux", {}, "/home/a")).toBe(join("/home/a", ".local", "share", "hivelive"));
    expect(defaultDataDir("linux", { XDG_DATA_HOME: "/data/xdg" }, "/home/a")).toBe(join("/data/xdg", "hivelive"));
  });

  it("use the bundled web app and FFmpeg only when they're there", () => {
    const empty = join(root, "empty");
    mkdirSync(empty);
    expect(packagedDefaults(empty, "win32")).toEqual({ NODE_ENV: "production", API_PORT: "8080" });

    const full = join(root, "full");
    mkdirSync(join(full, "web"), { recursive: true });
    mkdirSync(join(full, "ffmpeg", "bin"), { recursive: true });
    writeFileSync(join(full, "web", "index.html"), "<html>");
    writeFileSync(join(full, "ffmpeg", "bin", "ffmpeg.exe"), "");
    writeFileSync(join(full, "ffmpeg", "bin", "ffprobe.exe"), "");
    expect(packagedDefaults(full, "win32")).toEqual({
      NODE_ENV: "production",
      API_PORT: "8080",
      WEB_ROOT: join(full, "web"),
      FFMPEG_PATH: join(full, "ffmpeg", "bin", "ffmpeg.exe"),
      FFPROBE_PATH: join(full, "ffmpeg", "bin", "ffprobe.exe"),
    });
    // Linux/macOS binaries have no .exe: these don't count there.
    expect(packagedDefaults(full, "linux")).not.toHaveProperty("FFMPEG_PATH");
    // The version comes from the build's marker file.
    writeFileSync(join(full, "hivelive-package.json"), JSON.stringify({ version: "1.4.2", os: "windows", arch: "x64" }));
    expect(packagedDefaults(full, "win32").HIVELIVE_VERSION).toBe("1.4.2");
  });

  it("put the library, downloads, cache and plugins in the data folder, without overriding what's set", () => {
    const env: NodeJS.ProcessEnv = { MEDIA_ROOT: "D:\\Media", CACHE_ROOT: "" };
    applyDefaults(env, dataFolderDefaults(join(root, "data")));
    expect(env).toEqual({
      // Still set by hand (it fixes the library folder); the default goes under its own name.
      MEDIA_ROOT: "D:\\Media",
      HIVELIVE_DEFAULT_MEDIA_ROOT: join(root, "data", "media"),
      DOWNLOADS_ROOT: join(root, "data", "downloads"),
      CACHE_ROOT: join(root, "data", "cache"),
      PLUGINS_DIR: join(root, "data", "plugins"),
    });
  });

  it("open the browser at a local address", () => {
    expect(browserUrl("0.0.0.0", 8080)).toBe("http://localhost:8080");
    expect(browserUrl("127.0.0.1", 3000)).toBe("http://localhost:3000");
    expect(browserUrl("::", 8080)).toBe("http://localhost:8080");
    expect(browserUrl("192.168.1.20", 8080)).toBe("http://192.168.1.20:8080");
    expect(browserUrl("fd00::5", 8080)).toBe("http://[fd00::5]:8080");
  });

  it("check whether it's running at an address Node reaches (not localhost, which may mean ::1)", () => {
    expect(healthUrl("127.0.0.1", 8080)).toBe("http://127.0.0.1:8080");
    expect(healthUrl("0.0.0.0", 8080)).toBe("http://127.0.0.1:8080");
    expect(healthUrl("localhost", 8080)).toBe("http://127.0.0.1:8080");
    expect(healthUrl("::", 8080)).toBe("http://[::1]:8080");
    expect(healthUrl("192.168.1.20", 8080)).toBe("http://192.168.1.20:8080");
  });
});
