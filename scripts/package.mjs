#!/usr/bin/env node
// Builds a portable HiveLive for this machine's OS and CPU (addendum 2, phase D): one folder that runs with
// nothing else installed.
//
//   pnpm package [--ffmpeg <folder>] [--node <path>] [--out <folder>] [--installer]
//
//   --ffmpeg  the folder with ffmpeg and ffprobe to include: a static build, or (much smaller) a shared one, whose
//             libraries are copied too, from beside the programs or from ../lib. Its licence files come along.
//             Without it, the build uses whatever FFmpeg the machine has on PATH.
//   --node    the Node binary to include (default: the one running this script).
//   --out     where to put it (default: dist/hivelive-<version>-<os>-<arch>).
//   --installer  also build this OS's installer next to it (Windows: Inno Setup 6, installer/windows/hivelive.iss;
//             ISCC is found on PATH, in its usual folders, or from the ISCC variable).
//
// The result:
//   hivelive(.cmd)   the launcher: starts HiveLive and opens it in the browser (or just opens it if it's running)
//   node(.exe)       the Node runtime
//   app/             the server with its production dependencies (pnpm deploy), compiled to JavaScript
//   web/             the built web app
//   ffmpeg/          bin/ffmpeg and bin/ffprobe (and lib/ for a shared Linux build), if given, with FFmpeg's licence
//   hivelive.ico     the app icon
//   hivelive-package.json  marks the folder as a packaged build (version, OS, CPU): the app finds its files from it
//
// Native modules (Prisma's engine, argon2, WebTorrent's uTP and WebRTC) are this platform's, so build on each
// OS/CPU you want a package for.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { transformSync } from "esbuild";
import { writeIco } from "./icon.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values: args } = parseArgs({
  options: { ffmpeg: { type: "string" }, node: { type: "string" }, out: { type: "string" }, installer: { type: "boolean", default: false } },
});

const win = process.platform === "win32";
const exe = win ? ".exe" : "";
const osName = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform] ?? process.platform;
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const out = resolve(args.out ?? join(root, "dist", `hivelive-${version}-${osName}-${process.arch}`));
const app = join(out, "app");

function run(cmd, cmdArgs, opts = {}) {
  console.log(`> ${cmd} ${cmdArgs.join(" ")}`);
  const r = spawnSync(cmd, cmdArgs, { stdio: "inherit", shell: win && cmd === "pnpm", ...opts });
  if (r.status !== 0) {
    console.error(`Failed: ${cmd} ${cmdArgs.join(" ")}`);
    process.exit(r.status ?? 1);
  }
}

/** Bytes on disk, not following links (pnpm's node_modules links back into itself). */
function sizeOf(path) {
  const s = lstatSync(path);
  if (s.isSymbolicLink()) return 0;
  if (!s.isDirectory()) return s.size;
  return readdirSync(path).reduce((n, name) => n + sizeOf(join(path, name)), 0);
}

/** Files nothing loads at runtime: source maps, type declarations, readmes and changelogs (licences stay). */
const UNUSED_FILE = /(\.map|\.d\.[cm]?ts|^(readme|changelog|history)(\.[a-z]+)?|\.markdown)$/i;

/**
 * Packages the app can load, as real folders: its dependencies, theirs, and so on, including optional
 * dependencies and required peers, but not optional peers. (pnpm installs optional peers too: @prisma/client's
 * are the Prisma CLI and TypeScript, over 100 MB that nothing loads at runtime.)
 */
function reachablePackages(appDir) {
  const seen = new Set();
  const find = (fromDir, name) => {
    // Node's lookup: node_modules/<name> in this folder or any above it.
    for (let dir = fromDir; ; dir = dirname(dir)) {
      const candidate = join(dir, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
      if (dirname(dir) === dir) return null;
    }
  };
  const visit = (pkgDir) => {
    if (seen.has(pkgDir)) return;
    seen.add(pkgDir);
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    const optionalPeers = new Set(Object.entries(pkg.peerDependenciesMeta ?? {}).filter(([, m]) => m?.optional).map(([n]) => n));
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}).filter((n) => !optionalPeers.has(n)),
    ];
    for (const name of names) {
      const dir = find(pkgDir, name);
      if (dir) visit(dir);
    }
  };
  visit(realpathSync(appDir));
  return seen;
}

/** The package folders in a node_modules folder (scoped ones a level down), skipping pnpm's and npm's own. */
function packagesIn(modules) {
  if (!existsSync(modules)) return [];
  return readdirSync(modules)
    .filter((n) => !n.startsWith("."))
    .flatMap((n) => (n.startsWith("@") ? readdirSync(join(modules, n)).map((s) => join(modules, n, s)) : [join(modules, n)]))
    .filter((p) => existsSync(join(p, "package.json")));
}

/** Removes every installed package nothing can load (and what it alone brought), anywhere under the app. */
function pruneUnreachable(appDir) {
  const reachable = reachablePackages(appDir);
  let freed = 0;
  const removed = [];
  const sweep = (modules) => {
    for (const pkg of packagesIn(modules)) {
      if (reachable.has(realpathSync(pkg))) {
        sweep(join(pkg, "node_modules"));
      } else {
        freed += sizeOf(pkg);
        rmSync(pkg, { recursive: true, force: true });
        removed.push(relative(join(appDir, "node_modules"), pkg).replace(/\\/g, "/"));
      }
    }
  };
  sweep(join(appDir, "node_modules"));
  console.log(`${reachable.size} packages in use; removed ${removed.length} that nothing loads: ${removed.join(", ")}`);
  return freed;
}

/**
 * Compiles a HiveLive package's TypeScript to JavaScript in place (one file at a time, as tsx does when running
 * it), so the build needs no TypeScript loader and starts faster. Relative imports already say ".js". Its
 * package.json exports are pointed at the .js files; tests and TypeScript settings are dropped.
 */
function compilePackage(pkgDir) {
  const compileDir = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const s = lstatSync(path);
      if (s.isSymbolicLink()) continue;
      if (s.isDirectory()) {
        if (name !== "node_modules") compileDir(path);
      } else if (/\.d\.[cm]?ts$/.test(name)) {
        rmSync(path);
      } else if (name.endsWith(".ts")) {
        const { code } = transformSync(readFileSync(path, "utf8"), { loader: "ts", format: "esm", target: "node22", sourcefile: name });
        writeFileSync(path.slice(0, -3) + ".js", code);
        rmSync(path);
      }
    }
  };
  if (existsSync(join(pkgDir, "src"))) compileDir(join(pkgDir, "src"));
  for (const extra of ["test", "tsconfig.json", "vitest.config.ts"]) rmSync(join(pkgDir, extra), { recursive: true, force: true });
  const manifest = join(pkgDir, "package.json");
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  const toJs = (v) => (typeof v === "string" ? v.replace(/\.ts$/, ".js") : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJs(x)])));
  if (pkg.exports) pkg.exports = toJs(pkg.exports);
  if (pkg.main) pkg.main = toJs(pkg.main);
  delete pkg.scripts;
  delete pkg.devDependencies;
  // A fresh file: never write through to whatever the deployed one was copied from.
  rmSync(manifest);
  writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);
}

/** Deletes files matching `unused` under dir (links aren't followed). HiveLive's own packages are left alone. */
function prune(dir, unused) {
  let freed = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const s = lstatSync(path);
    if (s.isSymbolicLink()) continue;
    if (s.isDirectory()) {
      if (name !== "@hivelive") freed += prune(path, unused);
    } else if (unused.test(name)) {
      freed += s.size;
      rmSync(path);
    }
  }
  return freed;
}

// Fail early on a bad FFmpeg folder rather than after the slow steps.
let ffmpegDir = null;
if (args.ffmpeg) {
  ffmpegDir = resolve(args.ffmpeg);
  for (const tool of ["ffmpeg", "ffprobe"]) {
    if (!existsSync(join(ffmpegDir, tool + exe))) {
      console.error(`No ${tool}${exe} in ${ffmpegDir}`);
      process.exit(1);
    }
  }
}

console.log(`Packaging HiveLive ${version} for ${osName}-${process.arch} into ${out}`);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// 1. The web app.
run("pnpm", ["--filter", "@hivelive/web", "build"], { cwd: root });
cpSync(join(root, "apps", "web", "dist"), join(out, "web"), { recursive: true });

// 2. The server and only its production dependencies, as real files: a flat (hoisted) node_modules with no links,
//    which an installer or archive can carry, and nothing pointing back into this checkout.
run("pnpm", ["--filter", "@hivelive/server", "deploy", "--prod", "--legacy", "--config.node-linker=hoisted", app], {
  cwd: root,
  env: { ...process.env, CHECKPOINT_DISABLE: "1" },
});

// 3. The Prisma client for HiveLive's schema, with this platform's engine. pnpm deploy doesn't run @hivelive/db's
//    postinstall (prisma generate), and the Prisma CLI is a dev dependency, so: generate it in this checkout, as
//    the postinstall does, and copy it into the package's @prisma/client (the same version: one lockfile).
const checkoutDb = join(root, "packages", "db");
const prismaCli = createRequire(join(checkoutDb, "package.json")).resolve("prisma/build/index.js");
run(process.execPath, [prismaCli, "generate"], { cwd: checkoutDb, env: { ...process.env, CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" } });
/** The folder holding @prisma/client as seen from a package, where the generated client (.prisma/client) goes. */
const clientHome = (fromPackage) =>
  // <home>/node_modules/@prisma/client/package.json → <home>/node_modules
  dirname(dirname(dirname(createRequire(join(fromPackage, "package.json")).resolve("@prisma/client/package.json"))));
const dbDir = join(app, "node_modules", "@hivelive", "db");
const generated = join(clientHome(checkoutDb), ".prisma", "client");
const target = join(clientHome(dbDir), ".prisma", "client");
if (!existsSync(join(generated, "index.js"))) {
  console.error(`No generated Prisma client at ${generated}`);
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
// Skip the engine.tmpNNNN copies prisma generate leaves on Windows when the engine file was in use.
cpSync(generated, target, { recursive: true, filter: (src) => !/\.tmp\d+$/.test(src) });

// 3b. Trim what's never loaded. @prisma/client carries WebAssembly engines for edge runtimes and other databases;
//     HiveLive uses the native Node engine (runtime/library.js and the generated client's .node file).
const modules = join(app, "node_modules");
let freed = prune(join(clientHome(dbDir), "@prisma", "client", "runtime"), /^(?!library\.|index-browser\.)/);
freed += pruneUnreachable(app);
freed += prune(modules, UNUSED_FILE);
// pnpm's own bookkeeping and command shims: nothing at runtime.
for (const extra of [".pnpm", ".bin", ".modules.yaml"]) rmSync(join(modules, extra), { recursive: true, force: true });
console.log(`Trimmed ${Math.round(freed / 1024 / 1024)} MB of files nothing loads`);

// 3c. Compile HiveLive's own packages (the server and the workspace packages it uses) to JavaScript.
// The flat layout puts them all in node_modules/@hivelive.
const ours = [app, ...readdirSync(join(modules, "@hivelive")).map((n) => join(modules, "@hivelive", n))];
for (const dir of ours) compilePackage(dir);
console.log(`Compiled ${ours.length} HiveLive packages to JavaScript`);

// 4. The Node runtime.
copyFileSync(resolve(args.node ?? process.execPath), join(out, `node${exe}`));

// 5. FFmpeg: the two programs and, for a shared build, the libraries they load (once, instead of linked into both),
//    laid out as the build had them (Linux shared builds look in ../lib). Not ffplay, headers or link libraries.
//    FFmpeg builds with x264 are GPL: their licence travels with them.
if (ffmpegDir) {
  const SHARED_LIBRARY = win ? /\.dll$/i : /\.(so(\.\d+)*|dylib)$/;
  const bin = join(out, "ffmpeg", "bin");
  mkdirSync(bin, { recursive: true });
  for (const tool of ["ffmpeg", "ffprobe"]) copyFileSync(join(ffmpegDir, tool + exe), join(bin, tool + exe));
  const copyLibraries = (from, to) => {
    if (!existsSync(from)) return 0;
    let n = 0;
    for (const name of readdirSync(from)) {
      if (!SHARED_LIBRARY.test(name) || !statSync(join(from, name)).isFile()) continue;
      mkdirSync(to, { recursive: true });
      copyFileSync(join(from, name), join(to, name));
      n++;
    }
    return n;
  };
  const libraries = copyLibraries(ffmpegDir, bin) + copyLibraries(join(dirname(ffmpegDir), "lib"), join(out, "ffmpeg", "lib"));
  for (const dir of [ffmpegDir, dirname(ffmpegDir)]) {
    for (const name of readdirSync(dir)) {
      if (/^(license|copying|readme)/i.test(name) && statSync(join(dir, name)).isFile()) copyFileSync(join(dir, name), join(out, "ffmpeg", name));
    }
  }
  console.log(`FFmpeg: ${libraries ? `a shared build (${libraries} libraries)` : "a static build"}, ${Math.round(sizeOf(join(out, "ffmpeg")) / 1024 / 1024)} MB`);
} else {
  console.warn("No --ffmpeg folder given: this build will use FFmpeg from PATH, if the machine has it.");
}

// 6. The launcher.
if (win) {
  writeFileSync(
    join(out, "hivelive.cmd"),
    [
      "@echo off",
      "rem HiveLive: starts the server and opens it in your browser (or just opens it, if it's already running).",
      "rem Keep this window open while you use HiveLive; close it to stop. Settings: settings.env in the data folder.",
      "setlocal",
      'set "HIVELIVE_HOME=%~dp0"',
      'cd /d "%~dp0app"',
      '"%~dp0node.exe" src\\main.js --open %*',
      "",
    ].join("\r\n"),
  );
} else {
  const launcher = join(out, "hivelive");
  writeFileSync(
    launcher,
    [
      "#!/bin/sh",
      "# HiveLive: starts the server and opens it in your browser (or just opens it, if it's already running).",
      "# Stop it with Ctrl+C. Settings: settings.env in the data folder.",
      'HIVELIVE_HOME="$(cd "$(dirname "$0")" && pwd)"',
      "export HIVELIVE_HOME",
      'cd "$HIVELIVE_HOME/app" || exit 1',
      'exec "$HIVELIVE_HOME/node" src/main.js --open "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(launcher, 0o755);
}

// 7. Licence, icon, the marker the app recognises a packaged build by, and a short readme.
copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));
writeIco(join(out, "hivelive.ico"));
writeFileSync(join(out, "hivelive-package.json"), `${JSON.stringify({ version, os: osName, arch: process.arch }, null, 2)}\n`);
const dataPlace = {
  windows: "%LOCALAPPDATA%\\HiveLive",
  macos: "~/Library/Application Support/HiveLive",
  linux: "~/.local/share/hivelive (or $XDG_DATA_HOME/hivelive)",
}[osName];
writeFileSync(
  join(out, "README.txt"),
  [
    `HiveLive ${version} (${osName}, ${process.arch})`,
    "",
    `Start it with ${win ? "hivelive.cmd" : "./hivelive"}. It opens http://localhost:8080 in your browser; the first visit`,
    "creates the admin account.",
    "",
    `Your data (database, library, downloads, master.key) is kept in ${dataPlace}.`,
    "Back up that folder; master.key decrypts the passwords and API keys HiveLive stores.",
    "",
    "Settings go in settings.env in that folder, one per line, e.g.",
    "  API_PORT=8096           another port",
    "  API_HOST=0.0.0.0        reachable from other devices on your network",
    "  DATA_DIR=D:\\HiveLive    keep everything somewhere else (set this one in the environment instead)",
    "  MEDIA_ROOT=D:\\Media     the library somewhere else",
    "",
    "HiveLive is free software under the GNU AGPL v3 (LICENSE). FFmpeg, in ffmpeg/, has its own licence there.",
    "",
  ].join(win ? "\r\n" : "\n"),
);

console.log(`\nDone: ${out} (${Math.round(sizeOf(out) / 1024 / 1024)} MB)`);
console.log(`Run it with: ${join(out, win ? "hivelive.cmd" : "hivelive")}`);

// 8. The installer.
if (args.installer) {
  if (!win) {
    console.error("Installers for macOS and Linux aren't built by this script yet (addendum 2, phase D).");
    process.exit(1);
  }
  const iscc = findIscc();
  if (!iscc) {
    console.error("Inno Setup 6 isn't installed (ISCC.exe not found). Install it (winget install JRSoftware.InnoSetup) or set ISCC.");
    process.exit(1);
  }
  run(iscc, ["/Q", `/DSourceDir=${out}`, `/DAppVersion=${version}`, `/DOutputDir=${dirname(out)}`, join(root, "installer", "windows", "hivelive.iss")]);
  const setup = join(dirname(out), `hivelive-${version}-windows-x64-setup.exe`);
  console.log(`Installer: ${setup} (${Math.round(statSync(setup).size / 1024 / 1024)} MB)`);
}

function findIscc() {
  const candidates = [
    process.env.ISCC,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs", "Inno Setup 6", "ISCC.exe"),
    process.env["ProgramFiles(x86)"] && join(process.env["ProgramFiles(x86)"], "Inno Setup 6", "ISCC.exe"),
    process.env.ProgramFiles && join(process.env.ProgramFiles, "Inno Setup 6", "ISCC.exe"),
  ].filter(Boolean);
  const found = candidates.find((c) => existsSync(c));
  if (found) return found;
  const where = spawnSync("where", ["ISCC.exe"], { encoding: "utf8" });
  return where.status === 0 ? where.stdout.split(/\r?\n/)[0].trim() : null;
}
