# HiveLive — Networked Media Manager
## Project Blueprint Addendum 3: VPN binding for the built-in client

Status: **accepted and built (2026-11-28).**

## Goal

Someone who already uses a VPN (a provider's app, or WireGuard) can make HiveLive's built-in download client use
only that VPN connection, like qBittorrent's "network interface" setting, with a kill switch: if the VPN drops,
torrent traffic stops instead of falling back to the normal connection.

## Decisions

1. **Option 2 of four** considered (2026-11-28): bind the built-in client to a network connection the user
   already has. Not chosen: documenting "run everything behind a VPN" only (stays possible, and is how Docker
   users with Gluetun do it); HiveLive running its own WireGuard tunnel; signing in to VPN providers.
2. **Status is local only.** HiveLive shows the connection's name, its local address, whether it's up, whether
   the kill switch has paused anything, and the listening port. It never asks an outside "what's my IP" service.
3. **Torrent traffic only:** downloads, seeding and streaming (one engine). Metadata, subtitles, artwork,
   indexers and the P2P index stay on the normal connection.

## Design

- **The engine runs in its own process** (`@hivelive/torrent-clients/engine`: `EngineProcess` in HiveLive's
  process, `host` in the child), always, bound or not, so there's one code path. Binding means patching Node's
  networking, which must not touch HiveLive's other connections (Postgres, TMDB, indexers). The child is told
  what to do over IPC; streaming and FFmpeg read files from its loopback HTTP server as before. Its downloads'
  saved state still lives in HiveLive's database: the child asks its parent to save it.
- **Binding** (in the child only, before WebTorrent loads): every outgoing TCP connection gets the VPN
  connection's address as its local address (peers, HTTP trackers, web seeds); listening sockets and UDP (DHT,
  UDP trackers) bind to it; loopback stays as it is. What can't be pinned from JavaScript is switched off while
  bound: uTP (a native module), WebRTC peers (they find addresses on every interface), local peer discovery
  (multicast on the LAN) and UPnP/NAT-PMP.
- **Kill switch:** the child checks the chosen connection every couple of seconds. Missing, or without an IPv4
  address: it suspends the engine (every torrent stops, progress saved; streams refuse with the reason).
  Back, or with a new address: it rebinds and carries on. Downloads show as paused meanwhile, so nothing is
  marked failed.
- **Settings → Network connection for torrents**: "[Any connection] / [one of this machine's connections]", and
  the status above. Downloads shows a notice to everyone while the kill switch has paused things.

## Limits (to say plainly in Settings and the README)

- The VPN has to carry the traffic for that address: a full-tunnel VPN (the usual setup) does. A split tunnel
  that doesn't route the address may leave the client unable to connect: that fails closed, not open.
- Tracker host names are looked up through the system's DNS, which may not go through the VPN.
- No uTP or WebRTC peers while bound: fewer peers in some swarms.
- qBittorrent and Transmission bind themselves; this setting is for the built-in client (and streaming).
- IPv4 only. In Docker, the container's own connections are what it sees: put the container behind a VPN
  container instead.

## As built

- `bind.ts` patches `net.Socket#connect`, `net.Server#listen` and `dgram.Socket#bind` in the engine's process.
  With the connection down it binds everything to 192.0.2.1 (TEST-NET-1), so anything that still tried would fail.
- `host.ts` (child) and `EngineProcess` (parent, `process.ts`) talk over Node's IPC with structured clone
  (`protocol.ts`). The parent remembers the speed limits and whether downloads were restored, so a restarted or
  crashed child (restarted with backoff) carries on. `respond` goes through the child's 127.0.0.1 file server.
- `TorrentEngine.suspend(reason)` / `wake()` / `status()`; while suspended, downloads list as `paused` with
  `suspended: true`, so download sync shows them paused, never failed. A download restarted from its saved
  .torrent file keeps the peers its magnet link named (x.pe).
- Setting: `AppSetting` `torrentNetwork` (`NetworkService`, `GET`/`PUT /settings/download-client/network`, admin);
  `GET /downloads/client-status` carries `paused` for everyone. `buildApp` applies the setting before the engine's
  first start.
- Tests: `test/engine-process.test.ts` (suspend/wake, the child, IPC store, streaming over HTTP, a missing
  connection); `pnpm test:vpn` (`scripts/test-vpn.mjs`, `test/vpn/`): two internal Docker networks, a peer
  recording source addresses for peers, HTTP and UDP trackers and a honeypot on the "LAN" side, an unbound control
  run that must be seen from the LAN address, then a bound run with the tunnel's address removed and restored.
