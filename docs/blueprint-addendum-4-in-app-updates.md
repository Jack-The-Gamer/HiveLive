# HiveLive — Networked Media Manager
## Project Blueprint Addendum 4: updating from inside the app

Status: **accepted and built (2026-11-29).** Replaces addendum 2's "installing it is a download + run, not
silent" and "Nothing installs itself" (§D4) for the kinds of install listed below.

## Goal

An admin who sees "HiveLive X is available" can click **Update and restart**. HiveLive downloads the release,
checks it was signed by HiveLive's release key, installs it and starts again. The page reloads on the new version.

## Decisions

1. **Admin-triggered only.** Nothing downloads or installs on its own. The update check is unchanged (a bare GET
   for the latest release, §12), and turning it off turns this off too.
2. **Every download is checked against a signature, not only a checksum.** Release CI signs `SHA256SUMS` with an
   Ed25519 key (secret `RELEASE_SIGNING_KEY`). The public key is in the app (`apps/api/src/lib/release-key.ts`).
   HiveLive checks the signature, then the file's SHA-256, before it runs anything. A checksum file on its own would
   not protect against someone who could replace the release's files, since they could replace the checksums too.
   A build without a public key (or a release without `SHA256SUMS.sig`) can't update itself, and says so.
3. **Only what can update itself does.**

   | Install | In the app | How |
   |---|---|---|
   | Windows installer | Yes | Runs the new `…-setup.exe` with `/VERYSILENT /RELAUNCH=1`. The installer stops HiveLive (`--stop`), replaces it, and starts it again (`RelaunchAfterUpdate` in `hivelive.iss`). |
   | Portable folder (zip / tar.gz) | Yes, if the folder is writable | Unpacks the new build, whose `--apply-update <folder>` stops the old one, swaps the files (keeping the old ones in `.previous/`), starts it and waits for it to answer. If it doesn't answer in 3 minutes, it puts the old files back and starts those. |
   | macOS app | Not yet | Shows how to replace the app from the `.dmg`. Untested outside CI, and the app isn't signed. |
   | Linux .deb | No | `/opt/hivelive` belongs to root. Shows the `apt install` and `systemctl --user restart` commands. |
   | Docker | No | Shows `docker compose pull && docker compose up -d`. |
   | A checkout | No | Shows `git pull`. |

4. **The database is copied before it's upgraded.** Migrations only go forward. When a PGlite HiveLive starts
   on a different version from last time, it copies `DATA_DIR/db` to `DATA_DIR/backups/db-before-<version>`
   before migrating, and keeps the two newest copies. This covers every kind of upgrade, not only in-app ones.
   Postgres servers are backed up by whoever runs them.
5. **Same privacy rules as the check.** Downloads come only from the release's own files on GitHub (or the
   `UPDATE_CHECK_API` origin, for mirrors and tests), with the generic `User-Agent`, and send nothing else.

## Design

- **API (`UpdateService`):** `POST /settings/updates/install { version }` (admin, Origin-checked, rate-limited).
  The version must be the newer release the admin was shown. It reads the release by tag, downloads
  `SHA256SUMS` and `SHA256SUMS.sig` and checks them, then downloads the file for this install to
  `DATA_DIR/updates/`, hashing as it goes. Then it hands the file to the installer. The status view gains `install`:
  the kind, whether it can install, what to do instead, and the state (`idle` / `downloading` with progress /
  `installing` / `failed`). Browsers poll the status while an update runs, so admins see progress and members
  never get events about it.
- **Server (`apps/server/src/updater.ts`):** works out the install kind (`HIVELIVE_INSTALL=docker` in the image;
  no packaged build means a checkout; `unins000.exe` next to the app means the Windows installer; inside
  `.app/Contents/Resources` means macOS; `/opt/hivelive` means the .deb; anything else is portable). It names the
  release file for this install and applies it. `--apply-update` is handled in `main.ts` before the server's
  modules load, using only `node:` modules (`apply-update.ts`). Whatever an update starts (the installer, the
  helper, `--background`) gets the environment HiveLive was launched with (`launchEnv`), not `process.env`. Startup
  adds the packaged defaults to `process.env`, including `HIVELIVE_VERSION`, so the new version would report the
  old one. A real portable update on Windows showed this.
- **Web:** Settings → Updates and the update notice offer **Update and restart** when the install can, with
  a progress bar, or show what to do instead. While HiveLive restarts, a status bar waits for the
  new version and reloads the page. If it hasn't come back after 5 minutes, it points to `logs/update.log`.
- **Releases:** `node scripts/release-key.mjs generate` makes the key pair once: it writes the private key to a
  file outside the repository and puts the public key in `release-key.ts`. `node scripts/release-key.mjs sign`
  runs in the release workflow and refuses to sign with a key the app wouldn't accept. Forks set their own key
  with `UPDATE_PUBLIC_KEY` along with `UPDATE_CHECK_REPO`.

## Not done

- macOS self-update (needs a signed, notarized app first).
- Automatic undo for the Windows installer: if the new version fails to start, reinstall the previous setup.exe.
  The database copy from decision 4 covers the data.
- Delta updates: every update downloads the whole build (around 150 MB).
