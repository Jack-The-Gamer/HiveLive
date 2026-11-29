#!/usr/bin/env node
// Gets the FFmpeg that packaged builds bundle (addendum 2, phase D), as pinned in scripts/ffmpeg-builds.json, and
// prints the folder with ffmpeg and ffprobe in it (for `pnpm package --ffmpeg <that folder>`).
//
//   node scripts/fetch-ffmpeg.mjs [--out <folder>]   this machine's OS/CPU
//   node scripts/fetch-ffmpeg.mjs --pin              re-pin to BtbN's newest dated build of the same FFmpeg series
//
// Windows x64 and Linux x64/ARM64: BtbN's GPL shared builds, downloaded once and checked against the pinned
// SHA-256 (a mismatch or a missing file stops the build). macOS: built from the pinned source commits by
// scripts/build-ffmpeg-macos.sh (needs Xcode's command line tools; takes a while, so CI caches it).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pinsFile = join(root, "scripts", "ffmpeg-builds.json");
const pins = JSON.parse(readFileSync(pinsFile, "utf8"));
const { values: args } = parseArgs({ options: { out: { type: "string" }, pin: { type: "boolean", default: false } } });
const BTBN = "https://github.com/BtbN/FFmpeg-Builds/releases/download";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

async function download(url, file) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) fail(`Couldn't download ${url} (HTTP ${res.status}). If the pinned release is gone, re-pin: node scripts/fetch-ffmpeg.mjs --pin`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(file));
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Points ffmpeg-builds.json at BtbN's newest dated build of the pinned series (e.g. n9.1-…), with its checksums. */
async function pin() {
  const series = pins.btbn.version.match(/^n\d+\.\d+/)[0];
  const res = await fetch("https://api.github.com/repositories/292087234/releases?per_page=10", { headers: { Accept: "application/vnd.github+json" } });
  if (!res.ok) fail(`GitHub said HTTP ${res.status}`);
  for (const release of await res.json()) {
    if (!release.tag_name.startsWith("autobuild-")) continue;
    const names = Object.fromEntries(
      Object.entries({ "win32-x64": "win64", "linux-x64": "linux64", "linux-arm64": "linuxarm64" }).map(([key, target]) => [
        key,
        release.assets.find((a) => new RegExp(`^ffmpeg-${series.replace(".", "\\.")}-[\\w.-]+-${target}-gpl-shared-[\\d.]+\\.(zip|tar\\.xz)$`).test(a.name))?.name,
      ]),
    );
    if (Object.values(names).some((n) => !n)) continue;
    const sums = await (await fetch(`${BTBN}/${release.tag_name}/checksums.sha256`)).text();
    const sumOf = (name) => sums.split("\n").find((l) => l.trim().endsWith(`  ${name}`))?.split(/\s+/)[0];
    pins.btbn = {
      release: release.tag_name,
      version: names["linux-x64"].match(/^ffmpeg-(.+)-linux64/)[1],
      assets: Object.fromEntries(Object.entries(names).map(([key, file]) => [key, { file, sha256: sumOf(file) }])),
    };
    if (Object.values(pins.btbn.assets).some((a) => !/^[0-9a-f]{64}$/.test(a.sha256 ?? ""))) fail("The release's checksums.sha256 doesn't list every file");
    writeFileSync(pinsFile, `${JSON.stringify(pins, null, 2)}\n`);
    console.log(`Pinned ${release.tag_name} (${pins.btbn.version})`);
    return;
  }
  fail(`No recent BtbN build of FFmpeg ${series} found`);
}

async function fetchBtbn(key, out) {
  const asset = pins.btbn.assets[key];
  if (!asset) fail(`No pinned FFmpeg build for ${key}`);
  const bin = join(out, asset.file.replace(/\.(zip|tar\.xz)$/, ""), "bin");
  if (existsSync(join(bin, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"))) return bin;
  mkdirSync(out, { recursive: true });
  const archive = join(out, asset.file);
  if (!existsSync(archive) || sha256(archive) !== asset.sha256) {
    console.error(`Downloading ${asset.file} (${pins.btbn.release})`);
    await download(`${BTBN}/${pins.btbn.release}/${asset.file}`, archive);
  }
  const actual = sha256(archive);
  if (actual !== asset.sha256) {
    rmSync(archive, { force: true });
    fail(`${asset.file}: SHA-256 is ${actual}, expected ${asset.sha256}. Not using it.`);
  }
  // tar unpacks both. On Windows, its own (bsdtar, since Windows 10 1803), which reads zips: the GNU tar Git Bash
  // puts first on PATH takes "D:\..." for a remote host.
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const r = spawnSync(tar, ["-xf", archive, "-C", out], { stdio: "inherit" });
  if (r.status !== 0) fail(`Couldn't unpack ${archive}`);
  return bin;
}

function buildMacos(out) {
  const prefix = join(out, `macos-${process.arch}-${pins.source.ffmpeg.ref}`);
  const bin = join(prefix, "bin");
  if (existsSync(join(bin, "ffmpeg")) && existsSync(join(bin, "ffprobe"))) return bin;
  const r = spawnSync(
    "sh",
    [join(root, "scripts", "build-ffmpeg-macos.sh"), prefix, pins.source.ffmpeg.repo, pins.source.ffmpeg.commit, pins.source.x264.repo, pins.source.x264.commit],
    { stdio: ["ignore", process.stderr, "inherit"] },
  );
  if (r.status !== 0) fail("Building FFmpeg failed");
  return bin;
}

if (args.pin) {
  await pin();
} else {
  const out = resolve(args.out ?? join(root, "dist", "ffmpeg"));
  const key = `${process.platform}-${process.arch}`;
  const bin = process.platform === "darwin" ? buildMacos(out) : await fetchBtbn(key, out);
  // Only the path on stdout, for scripts: pnpm package --ffmpeg "$(node scripts/fetch-ffmpeg.mjs)"
  console.log(bin);
  if (!readdirSync(bin).some((n) => n.startsWith("ffprobe"))) fail(`No ffprobe in ${bin}`);
}
