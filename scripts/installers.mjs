// Installers for a packaged build (scripts/package.mjs --installer), one per OS (addendum 2, phase D):
//   Windows  Inno Setup 6 setup.exe (installer/windows/hivelive.iss)
//   Linux    .deb: /opt/hivelive, the `hivelive` command, a desktop entry and icons, a systemd user service
//   macOS    HiveLive.app in a .dmg, starting at login through a LaunchAgent (installer/macos/)
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { png, writeIcns } from "./icon.mjs";

function run(cmd, args, opts = {}) {
  console.log(`> ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.status !== 0) throw new Error(`Failed: ${cmd} ${args.join(" ")}`);
}

const mb = (file) => Math.round(statSync(file).size / 1024 / 1024);

/** Builds this OS's installer from the packaged build in `out`; returns its path. */
export function buildInstaller({ root, out, version }) {
  if (process.platform === "win32") return windows({ root, out, version });
  if (process.platform === "linux") return deb({ root, out, version });
  if (process.platform === "darwin") return macos({ root, out, version });
  throw new Error(`No installer for ${process.platform}`);
}

// ---- Windows ----

function windows({ root, out, version }) {
  const iscc = findIscc();
  if (!iscc) throw new Error("Inno Setup 6 isn't installed (ISCC.exe not found). Install it (winget install JRSoftware.InnoSetup) or set ISCC.");
  run(iscc, ["/Q", `/DSourceDir=${out}`, `/DAppVersion=${version}`, `/DOutputDir=${dirname(out)}`, join(root, "installer", "windows", "hivelive.iss")]);
  const setup = join(dirname(out), `hivelive-${version}-windows-x64-setup.exe`);
  console.log(`Installer: ${setup} (${mb(setup)} MB)`);
  return setup;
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

// ---- Linux (.deb) ----

function deb({ root, out, version }) {
  const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
  if (!arch) throw new Error(`No .deb for ${process.arch}`);
  const stage = join(dirname(out), `deb-${arch}`);
  rmSync(stage, { recursive: true, force: true });
  const opt = join(stage, "opt", "hivelive");
  mkdirSync(dirname(opt), { recursive: true });
  // verbatimSymlinks: keep FFmpeg's relative library links as they are.
  cpSync(out, opt, { recursive: true, verbatimSymlinks: true });

  mkdirSync(join(stage, "usr", "bin"), { recursive: true });
  symlinkSync("/opt/hivelive/hivelive", join(stage, "usr", "bin", "hivelive"));
  const share = join(stage, "usr", "share");
  mkdirSync(join(share, "applications"), { recursive: true });
  copyFileSync(join(root, "installer", "linux", "hivelive.desktop"), join(share, "applications", "hivelive.desktop"));
  for (const size of [48, 128, 256]) {
    const dir = join(share, "icons", "hicolor", `${size}x${size}`, "apps");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "hivelive.png"), png(size));
  }
  mkdirSync(join(share, "doc", "hivelive"), { recursive: true });
  copyFileSync(join(out, "LICENSE"), join(share, "doc", "hivelive", "copyright"));
  const units = join(stage, "usr", "lib", "systemd", "user");
  mkdirSync(units, { recursive: true });
  copyFileSync(join(root, "installer", "linux", "hivelive.service"), join(units, "hivelive.service"));

  // Plain files, whatever modes the checkout gave them (a checkout on a Windows drive marks everything executable).
  for (const file of [join(share, "applications", "hivelive.desktop"), join(units, "hivelive.service"), join(share, "doc", "hivelive", "copyright")]) {
    chmodSync(file, 0o644);
  }

  const control = join(stage, "DEBIAN");
  mkdirSync(control, { recursive: true });
  const installedKb = Math.ceil(du(stage) / 1024);
  writeFileSync(
    join(control, "control"),
    [
      "Package: hivelive",
      `Version: ${version}`,
      `Architecture: ${arch}`,
      "Maintainer: HiveLive <https://github.com/Jack-The-Gamer/HiveLive>",
      `Installed-Size: ${installedKb}`,
      // Node and the bundled FFmpeg need glibc, and Prisma's query engine OpenSSL 3 (libssl3t64 from Ubuntu 24.04).
      // Everything else is inside the package.
      "Depends: libc6 (>= 2.31), libssl3 | libssl3t64",
      "Section: video",
      "Priority: optional",
      "Homepage: https://github.com/Jack-The-Gamer/HiveLive",
      "Description: Self-hosted media manager: search, download, stream and organize",
      " HiveLive searches the indexers you add, downloads with its own torrent client (or",
      " qBittorrent/Transmission), organizes a library with metadata, and plays it in the browser.",
      "",
    ].join("\n"),
  );
  const postinst = join(control, "postinst");
  writeFileSync(
    postinst,
    [
      "#!/bin/sh",
      "set -e",
      'if [ "$1" = "configure" ]; then',
      '  echo "HiveLive is installed. Open it from your apps menu, or run: hivelive"',
      '  echo "To start it at every login, as your own user: systemctl --user enable --now hivelive"',
      '  echo "To keep that running after you log out: loginctl enable-linger \\"\\$USER\\""',
      '  if [ -n "$2" ]; then echo "Updated: restart a running HiveLive with: systemctl --user restart hivelive (or hivelive --stop, then start it)"; fi',
      "fi",
      "",
    ].join("\n"),
  );
  chmodSync(postinst, 0o755);

  const file = join(dirname(out), `hivelive_${version}_${arch}.deb`);
  run("dpkg-deb", ["--build", "--root-owner-group", stage, file]);
  rmSync(stage, { recursive: true, force: true });
  console.log(`Installer: ${file} (${mb(file)} MB)`);
  return file;
}

function du(path) {
  const r = spawnSync("du", ["-sb", path], { encoding: "utf8" });
  return Number(r.stdout.split(/\s/)[0]) || 0;
}

// ---- macOS (.app in a .dmg) ----

const BUNDLE_ID = "io.github.jack-the-gamer.hivelive";

function macos({ root, out, version }) {
  const stage = join(dirname(out), `dmg-${process.arch}`);
  rmSync(stage, { recursive: true, force: true });
  const contents = join(stage, "HiveLive.app", "Contents");
  const resources = join(contents, "Resources");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(resources, { recursive: true });
  cpSync(out, join(resources, "hivelive"), { recursive: true, verbatimSymlinks: true });
  writeIcns(join(resources, "hivelive.icns"));

  const template = (name) => readFileSync(join(root, "installer", "macos", name), "utf8").replaceAll("@VERSION@", version).replaceAll("@BUNDLE_ID@", BUNDLE_ID);
  writeFileSync(join(contents, "Info.plist"), template("Info.plist"));
  const exe = join(contents, "MacOS", "HiveLive");
  writeFileSync(exe, template("HiveLive.sh"));
  chmodSync(exe, 0o755);

  // Unsigned builds still need a signature to run on Apple silicon: sign ad hoc (Decision 5 covers real signing).
  run("codesign", ["--force", "--deep", "--sign", "-", join(stage, "HiveLive.app")]);
  symlinkSync("/Applications", join(stage, "Applications"));
  const file = join(dirname(out), `hivelive-${version}-macos-${process.arch}.dmg`);
  rmSync(file, { force: true });
  run("hdiutil", ["create", "-volname", "HiveLive", "-srcfolder", stage, "-ov", "-format", "UDZO", file]);
  rmSync(stage, { recursive: true, force: true });
  console.log(`Installer: ${file} (${mb(file)} MB)`);
  return file;
}
