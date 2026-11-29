# Security

How HiveLive protects a self-hosted install, what it deliberately leaves open, and how dependencies are
checked. Blueprint §12 sets the goals; this page describes what the code does.

## Who it's built for

One household on one server: an admin and some members, on a home network, ideally reached from outside through
a VPN. Members are trusted not to attack the server but shouldn't be able to change its setup or each other's
things. Anyone on the internet, and any other web page a member visits, is untrusted.

## Sign-in and sessions

- Passwords are hashed with argon2id. Sign-in takes the same time whether or not the username exists.
- Sessions are random 32-byte tokens, stored server-side only as a SHA-256 hash (in the database's `KvEntry`
  table), so a copy of the database can't be replayed. Signing out deletes the session at
  once. Expiry slides forward with use (`SESSION_TTL_DAYS`, default 30).
- The cookie is `HttpOnly` and `SameSite=Lax`, and `Secure` when `SESSION_COOKIE_SECURE=true` (set it once HiveLive
  is served over HTTPS).
- First-run setup only works while there are no users.

## Who can do what

- **Signed out:** only `/health`, `/auth/status`, `/auth/setup`, `/auth/login` and `/auth/logout`.
- **Members:** search, download, library, playback, streaming while downloading, subtitles, tracking, their own
  notifications and webhook. They see every download but can only pause, resume, organize or remove their own.
- **Admins:** everything else: indexers, the P2P index, the download client, metadata and subtitle keys, plugins, streaming
  and playback settings, fixing matches, deleting library items, and anyone's downloads.

`apps/api/test/route-guards.test.ts` calls every registered route signed out and as a member. A route without a
guard, or a change to the admin-only list, fails it.

## Requests from other sites

- **Cross-site request forgery:** `SameSite=Lax` stops other sites from sending the cookie, but it ignores
  ports. So a page from another app on the same host (`http://nas:5000` next to HiveLive on `:8080`) would still
  send it. HiveLive therefore refuses `POST`/`PUT`/`PATCH`/`DELETE` requests whose `Origin` isn't its own
  address. The API also only accepts JSON bodies, which plain HTML forms can't send.
- **The realtime socket** (`/socket.io`) applies the same `Origin` check, and needs a valid session.
- **Behind a reverse proxy that rewrites the `Host` header**, set `HIVELIVE_PUBLIC_URL` to the address people
  open, so their requests are recognised as HiveLive's own.

## Headers

HiveLive serves the web app itself and sends these headers with it: a Content-Security-Policy
that only allows scripts, media and connections from HiveLive itself, `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`.

## Rate limits

Per client IP, and each row has its own counter (`apps/api/src/lib/rate-limits.ts`):

| What | Limit |
|---|---|
| Sign-in and first-run setup | 10 per 15 minutes |
| Search (indexers ban busy clients) | 30 per minute |
| Adding downloads | 30 per minute |
| Subtitle search and download (OpenSubtitles' daily quota) | 20 per minute |
| Starting a stream while downloading | 10 per minute |
| Starting a conversion (seeking starts a new one) | 60 per minute |
| Saving or testing a webhook | 10 per minute |
| Uploading a plugin | 10 per minute |
| Checking for updates now | 10 per minute |
| Installing an update | 5 per 10 minutes |

Behind a proxy, client IPs come from `X-Forwarded-For` only when `TRUST_PROXY=true`. Set it only when HiveLive
is reachable through your reverse proxy alone; otherwise anyone could pick their own IP. Counts are kept in the
database, so they're shared when the API and worker run separately.

## Files and outgoing requests

- **Files:** streaming, subtitles and deletes are confined to the media folder (and HiveLive's cache). Conversion
  files are served by checked names from the viewer's own session.
- **Artwork:** only fetched from the metadata providers' image hosts, only as JPEG/PNG/WebP (never SVG), without
  following redirects. Browsers never contact the providers directly.
- **Webhooks:** never to localhost, link-local or cloud-metadata addresses, and without following redirects. LAN
  addresses are allowed, because self-hosted ntfy and Gotify usually live there. This means a member's webhook
  test can reach other machines on the LAN (POST only; the response body isn't shown).
- **Indexer and download-client URLs** are set by admins and can point anywhere, including the LAN.
- **Plugins** run in a separate worker thread, in a VM context with no access to Node, files, the network or the
  database except through checked messages (`packages/plugins`). They can only reach the hosts their manifest
  declares, plus an address the user gave them (a notification plugin's server), which gets the same checks as a
  webhook. A plugin that tries any other host is switched off. Redirects aren't followed for them. They're still
  code you install, so only install plugins you trust.
- **Update check:** while an admin uses HiveLive, at most once a day (or on "Check now"), one GET to GitHub's API
  for the configured repository's latest release, with a generic `User-Agent: HiveLive` and nothing else: no
  cookies, ids, version or counts. Admins turn it off in Settings → Updates; `UPDATE_CHECK=false` turns it off
  for good. Nothing is downloaded or installed automatically.
- **Installing an update** (addendum 4, admins only): HiveLive downloads the release's `SHA256SUMS`,
  `SHA256SUMS.sig` and the one file for this install. Downloads come only from that repository's GitHub release
  downloads, or the `UPDATE_CHECK_API` origin. It checks the signature (Ed25519) against the public key built into
  the app (`apps/api/src/lib/release-key.ts`, or `UPDATE_PUBLIC_KEY`), then the file's SHA-256, and only then
  runs it. A checksum alone wouldn't help against someone able to replace the release's files. The private key
  is only in the release workflow's secrets. Anyone who can set HiveLive's environment can change the key, but they
  can already run code as HiveLive.

## Stored secrets

Indexer API keys, download-client passwords, the TMDB key, OpenSubtitles credentials and webhook URLs are
encrypted with AES-256-GCM using `HIVELIVE_MASTER_KEY` (lite mode: `master.key` in the data folder). They're
never sent back to the browser. Back the master key up separately from the database.

## P2P index

Off until an admin opts in. Opted-in HiveLives find each other on the public BitTorrent DHT and exchange titles
and infohashes over a direct connection. There is no account and no central server. What is stored is the
listing and a random peer id, for a couple of days after the peer last sent it. Addresses, account names, file
paths and video are not stored. A peer in the swarm can see this machine's network address. `P2P_INDEX_PORT`
is the listening port (a free port unless you set one). The exchange stays on the normal connection, not the
VPN-bound torrent engine.

## Dependencies

- `pnpm audit --audit-level=high` runs in CI. A new high or critical advisory fails the build.
- Fixes for nested dependencies go in `overrides` in `pnpm-workspace.yaml`. Advisories that can't affect HiveLive
  are listed under `auditConfig.ignoreGhsas` there, each with the reason. Currently:
  - `ip` (GHSA-2p57-rm9w-gvfp): only used by BitTorrent tracker *server* code; HiveLive only runs the tracker
    client. No fixed version exists.
- Prisma's CLI pins `deepmerge-ts` 7, which has a stack-exhaustion bug. It's overridden to 8. It only merges
  Prisma's own config file at build time.
- Prisma's config loader pins `effect` 3.21.0, which has a ReDoS bug (GHSA-7589-6fvf-x4pw). It's overridden to
  3.22.1 or later (same major version). It only runs when the Prisma CLI reads its own config.
- Packages that run install scripts must be allowed in `onlyBuiltDependencies`.
- No telemetry or analytics packages (blueprint §12).

## Accounts

- **Two-factor.** Optional, per account. Settings → Account shows a key for an authenticator app (SHA-1, 6 digits,
  30 seconds) and eight one-time recovery codes. The secret is encrypted with the master key. An admin can turn
  another account's two-factor off from Settings → People when a phone is lost.
- **Lockout.** Five wrong passwords or codes lock that account for 15 minutes (`ACCOUNT_LOCKED`), on top of the
  per-IP limit. A wrong username still looks like a wrong password. An admin can unlock early.
- **People.** An admin adds and removes members in Settings → People. Members can't change server settings. The
  last admin can't be removed, and you can't remove yourself.
- **Proxy sign-in.** With `TRUST_PROXY=true` and `AUTH_PROXY_HEADER` set (`Remote-User` for Authelia,
  `X-authentik-username` for Authentik), `POST /api/v1/auth/proxy` signs in that username, creating a member the
  first time. The proxy must strip any value the browser sent. HiveLive's own two-factor is skipped, because the
  proxy already authenticated them. Create the admin in HiveLive first; the header can't do that.
