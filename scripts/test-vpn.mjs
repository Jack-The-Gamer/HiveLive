#!/usr/bin/env node
// Checks binding torrents to a VPN's connection on Linux (addendum 3), in Docker: two internal networks stand in
// for the VPN ("tunnel") and the normal connection ("lan"). A peer container on both records where every
// connection comes from; the engine's container (packages/torrent-clients/test/vpn/engine.ts) binds to the
// tunnel, then takes its address away to trip the kill switch. Usage: pnpm test:vpn
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const image = "hivelive-test-env:local";
const volume = "hivelive-vpn-test-work";
const nets = { tunnel: ["hivelive-vpn-tunnel", "10.231.1"], lan: ["hivelive-vpn-lan", "10.231.2"] };
const peer = "hivelive-vpn-peer";
const engine = "hivelive-vpn-engine";

const docker = (args, quiet = false) => spawnSync("docker", args, { stdio: quiet ? "ignore" : "inherit", cwd: root }).status ?? 1;
const must = (args) => {
  if (docker(args) !== 0) throw new Error(`docker ${args.join(" ")} failed`);
};

function cleanup() {
  docker(["rm", "-f", peer, engine], true);
  for (const [name] of Object.values(nets)) docker(["network", "rm", name], true);
  docker(["volume", "rm", volume], true);
}

let status = 1;
cleanup();
try {
  // The same image as `pnpm test:linux` (the Dockerfile on stdin: no build context to upload).
  const built = spawnSync("docker", ["build", "-q", "-t", image, "-"], {
    input: readFileSync(join(root, "docker", "Dockerfile.test")),
    stdio: ["pipe", "inherit", "inherit"],
  });
  if (built.status !== 0) throw new Error("Couldn't build the test image");

  // Install once into a volume both containers use (this step needs the internet; the test networks don't have it).
  console.log("Installing in a Linux container…");
  must(["volume", "create", volume]);
  must(["run", "--rm", "-v", `${root}:/src:ro`, "-v", `${volume}:/work`, image, "sh", "/src/scripts/linux-test.sh", "--version"]);

  for (const [name, prefix] of Object.values(nets)) must(["network", "create", "--internal", "--subnet", `${prefix}.0/24`, name]);
  const create = (name, last, extra, command) => {
    must(["create", "--name", name, "--network", nets.tunnel[0], "--ip", `${nets.tunnel[1]}.${last}`, "-v", `${volume}:/work`, "-w", "/work/packages/torrent-clients", ...extra, image, ...command]);
    must(["network", "connect", "--ip", `${nets.lan[1]}.${last}`, nets.lan[0], name]);
  };

  create(peer, 10, [], ["node", "test/vpn/peer.mjs"]);
  must(["start", peer]);
  // Wait for the peer to say it's ready.
  for (let i = 0; i < 60; i++) {
    const logs = spawnSync("docker", ["logs", peer], { encoding: "utf8" });
    if (logs.stdout.includes("peer ready")) break;
    if (i === 59) throw new Error(`The peer didn't start:\n${logs.stdout}${logs.stderr}`);
    await new Promise((r) => setTimeout(r, 1000));
  }

  const env = {
    VPN_TUNNEL_ADDRESS: `${nets.tunnel[1]}.20`,
    VPN_LAN_ADDRESS: `${nets.lan[1]}.20`,
    VPN_PEER_TUNNEL: `${nets.tunnel[1]}.10`,
    VPN_PEER_LAN: `${nets.lan[1]}.10`,
  };
  // NET_ADMIN: the test takes the tunnel's address away and gives it back.
  create(engine, 20, ["--cap-add", "NET_ADMIN", ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`])], ["node", "--import", "tsx", "test/vpn/engine.ts"]);
  status = docker(["start", "-a", engine]);
  if (status !== 0) {
    console.log("\nPeer container's log:");
    docker(["logs", peer]);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
} finally {
  cleanup();
}
process.exit(status);
