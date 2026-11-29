# Running HiveLive on a NAS

This guide covers Synology, Unraid and TrueNAS SCALE, and other Linux boxes that run Docker (Raspberry Pi,
mini PCs). The [README](../README.md#install-with-docker-recommended) has the general Docker steps; this page
adds what's different on a NAS.

## 1. Pick a setup

| | Lite (`docker/docker-compose.lite.yml`) | Standard (`docker/docker-compose.yml`) |
|---|---|---|
| Containers | 1 | 2 (HiveLive, Postgres) |
| Database | PGlite, stored as files in your data folder | Postgres in its own volume |
| Settings needed | None | `POSTGRES_PASSWORD`, `HIVELIVE_MASTER_KEY` |
| Suits | A household, low-power NAS boxes and boards | Many people at once, big libraries |

Both have the same features. If you're unsure, start with lite. Moving a database between the two isn't
automated yet, but the library folder can be shared, so organizing it again rebuilds the library.

## 2. Get HiveLive onto the NAS

There's no published image yet, so the NAS builds it from the source:

1. **Put the source in a folder on the NAS**, either with `git clone` or by downloading the repository's ZIP and
   extracting it. Use a folder for apps, not your media share. For example:
   - **Synology:** `/volume1/docker/hivelive`
   - **Unraid:** `/mnt/user/appdata/hivelive`
   - **TrueNAS SCALE:** a dataset such as `/mnt/tank/apps/hivelive`
2. **Open a shell on the NAS** (SSH), and `cd` into that folder:
   - **Synology:** turn on SSH under **Control Panel → Terminal & SNMP**, then run Docker commands with `sudo`.
   - **Unraid:** use the web terminal (the `>_` icon), or SSH. The **Docker Compose Manager** plugin (Community
     Applications) adds `docker compose` if it's missing, and can also run the compose file from the web UI.
   - **TrueNAS SCALE (24.10 or newer):** SSH as an admin and use `sudo`. Containers started this way don't appear
     under **Apps**, and TrueNAS updates don't touch them.
3. **Build and start it** (lite shown; use `docker/docker-compose.yml` for the standard setup):

   ```bash
   docker compose -f docker/docker-compose.lite.yml up -d --build
   ```

   The first build takes several minutes and downloads the dependencies. Later builds reuse most of it.

**Small boards (e.g. Raspberry Pi):** building needs a 64-bit OS (arm64) and enough free memory. If the build
runs out of memory, build on a PC instead and copy the image across:

```bash
docker buildx build --platform linux/arm64 -f docker/Dockerfile -t hivelive:local --load .
```

```bash
docker save hivelive:local -o hivelive.tar
```

Copy `hivelive.tar` to the board, run `docker load -i hivelive.tar` there, then start it with the
compose command above without `--build`.

## 3. Folders and permissions

HiveLive needs one folder that holds both the organized library and the downloads:

```
hivelive/          ← HIVELIVE_DATA
  media/           ← the organized library (Movies/, TV/, Anime/)
  downloads/       ← where the download client saves
  cache/  plugins/  master.key   ← HiveLive's own files (master.key only if HIVELIVE_MASTER_KEY isn't set)
  db/              ← lite mode only: the database
```

**Keep `media/` and `downloads/` in that one folder.** HiveLive hardlinks finished downloads into the library, so
a file isn't stored twice. Hardlinks only work within one mount (and on Unraid, within one share), and otherwise
every file is copied. In Docker the library folder is fixed at `/data/media` (`MEDIA_ROOT`), so first run just shows
it: choose where it lives on the NAS with the folder you mount, not in the browser.

Set these in `docker/.env` (copy `docker/.env.example` to create it):

- **`HIVELIVE_DATA`:** the folder's path on the NAS, e.g. `/volume1/media/hivelive` (Synology),
  `/mnt/user/media/hivelive` (Unraid) or `/mnt/tank/media/hivelive` (TrueNAS).
- **`PUID` / `PGID`:** the user and group HiveLive runs as. Files it creates are owned by them, and they must be
  able to write to the folder:
  - **Synology:** your DSM user. Run `id` over SSH: the first user you create is often `uid=1026`, and the
    `users` group is `100`. Also give that user read/write on the shared folder (**Control Panel → Shared
    Folder → Edit → Permissions**).
  - **Unraid:** `99` / `100` (`nobody` / `users`), the owner of user shares.
  - **TrueNAS SCALE:** `568` / `568` (the `apps` user), or your own user. Give it Modify on the dataset
    (**Datasets → Permissions**).
  - **Anywhere else:** run `id` as the user that owns the folder.
- **Create the folder before the first start.** If Docker creates it, it belongs to root and HiveLive can't write
  to it. Lite mode stops with an error that says so.

## 4. The download client

HiveLive downloads torrents itself, into `downloads/`, so there's nothing to set up. If you'd rather use
qBittorrent or Transmission (for example one already tied to a VPN; HiveLive in Docker can't bind to the host's
VPN connection itself), choose it under **Settings → Download client**
and point it at the same `downloads/` folder:

- **In the same compose file:** uncomment the `qbittorrent` service. In HiveLive's **Settings → Download
  client**, use `http://qbittorrent:8080` and save path `/data/downloads`. No path mapping is needed, because both
  containers see the folder as `/data`.
- **A client that's already installed** (e.g. the Synology or Unraid qBittorrent/Transmission app): give it the
  same folder. Then add a path mapping in HiveLive if it reports different paths. For example, qBittorrent's
  `/downloads` might be HiveLive's `/data/downloads`. Use the NAS's address (not `localhost`) in the client URL.

## 5. Network and HTTPS

- **Port:** HiveLive listens on `HIVELIVE_PORT` (default `8080`). Change it if something else on the NAS uses
  8080. DSM itself uses 5000/5001.
- **Other devices:** set `HIVELIVE_BIND=0.0.0.0` so phones and TVs on your network can reach it. By default only
  the NAS itself can.
- **From outside your home:** prefer a VPN (Tailscale, WireGuard; both run on these NAS systems) over opening a
  port on your router.
- **HTTPS with the NAS's reverse proxy** (e.g. Synology **Control Panel → Login Portal → Advanced → Reverse
  Proxy**, or Nginx Proxy Manager on Unraid):
  - Forward to `http://<nas>:<HIVELIVE_PORT>`.
  - Allow WebSockets (on Synology: **Custom Header → Create → WebSocket**). Live updates use them.
  - Set `SESSION_COOKIE_SECURE=true` and `TRUST_PROXY=true` in `docker/.env`, so login limits count each
    visitor's address rather than the proxy's.

## 6. Hardware-accelerated conversion

HiveLive converts video the browser can't play. A GPU makes that much lighter. **Settings → Playback** shows
which encoder is in use. Uncomment the GPU lines under `hivelive` in the compose file, then restart:

- **Synology:** Intel models with integrated graphics have `/dev/dri`; pass it through with `devices` and set
  `group_add` to the group that owns `/dev/dri/renderD128` (`stat -c %g /dev/dri/renderD128`). Models with an
  AMD Ryzen CPU and no graphics (e.g. DS923+) convert on the CPU.
- **Unraid:**
  - **Intel:** install the **Intel GPU TOP** plugin so `/dev/dri` exists, then pass it through as above.
  - **NVIDIA:** install the **Nvidia Driver** plugin. If the compose file's `deploy` block isn't accepted, use
    `runtime: nvidia` with `NVIDIA_VISIBLE_DEVICES=all` and `NVIDIA_DRIVER_CAPABILITIES=all` in the environment,
    as other Unraid containers do.
- **TrueNAS SCALE:** Intel and AMD GPUs appear as `/dev/dri`, as above. NVIDIA needs the NVIDIA driver turned on
  under **Apps → Configuration → Settings**.
- **AMD (VA-API):** also set `EXTRA_PACKAGES=mesa-va-drivers` in `docker/.env` and rebuild.
- **Raspberry Pi and other ARM boards:** conversion uses the CPU and is slow. Files that play directly (H.264/AAC
  in MP4 or MKV) need no conversion.

## 7. Low-power tips

- Use lite mode.
- Set `MAX_TRANSCODES=1` and `MAX_PREVIEWS=1` in `docker/.env`, so one conversion or stream can't starve the
  rest. To find what the NAS can really manage, run the conversion benchmark in the container
  (README → [How many conversions at once](../README.md#how-many-conversions-at-once)).
- Turn on hardware acceleration if the NAS has a GPU.

## 8. Updates and backups

**Update:** get the new source (`git pull`, or extract the new ZIP over the old folder), then run the same
`up -d --build` command. Database changes are applied on start. Your data folder isn't touched.

**Back up:**
- **Lite:** stop it (`docker compose -f docker/docker-compose.lite.yml stop`), copy the whole data folder, then
  start it again. Copying `db/` while HiveLive runs can give a broken copy. `master.key` is in there, and without
  it, stored passwords and API keys can't be decrypted.
- **Standard:**
  - The database: `docker compose -f docker/docker-compose.yml exec postgres pg_dump -U hivelive hivelive > hivelive.sql`
  - `docker/.env` (it holds `HIVELIVE_MASTER_KEY`).
  - The data folder.
- NAS snapshots (Btrfs on Synology, ZFS on TrueNAS) are a good fit for the data folder. For lite mode, take them
  while HiveLive is stopped, or treat them as crash-consistent.

## Troubleshooting

- **Lite mode says it can't write to the data folder:** `PUID`/`PGID` don't match the folder's owner, or the
  folder was created by Docker as root. Fix the owner (`chown -R <PUID>:<PGID> <folder>`) or the share
  permissions.
- **Downloads finish but never show up in the library:** HiveLive can't see qBittorrent's or Transmission's path. Check the
  path mapping in **Settings → Download client**. The downloads page shows the path it tried.
- **Files are copied, not hardlinked (disk use doubles):** `media/` and `downloads/` are on different mounts or
  shares. Put them in the one `HIVELIVE_DATA` folder.
- **Logs:** `docker compose -f docker/docker-compose.lite.yml logs -f`, or the container's log view in
  Container Manager / the Unraid Docker tab / TrueNAS.
