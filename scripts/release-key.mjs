#!/usr/bin/env node
// HiveLive's release signing key (addendum 4): in-app updates only install files listed in a SHA256SUMS that
// this key signed.
//
//   node scripts/release-key.mjs generate [--out <file>]
//     Makes a new Ed25519 key pair, once. The private key goes to <file> (default: hivelive-release-key.pem in your
//     home folder; it is never overwritten), and the public key into apps/api/src/lib/release-key.ts. Then:
//       gh secret set RELEASE_SIGNING_KEY --body "$(cat <file>)"                          (macOS, Linux, Git Bash)
//       gh secret set RELEASE_SIGNING_KEY --body (Get-Content -Raw <file>)                (PowerShell)
//     or paste the file's contents under GitHub → the repository → Settings → Secrets and variables → Actions.
//     Keep a copy of the file somewhere safe and offline, and commit release-key.ts.
//
//   node scripts/release-key.mjs sign <SHA256SUMS>
//     Signs the file with the private key in RELEASE_SIGNING_KEY (PEM) and writes <SHA256SUMS>.sig (base64).
//     Refuses a key whose public half isn't the one in release-key.ts, since the app would reject what it signs.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const keyFile = join(root, "apps", "api", "src", "lib", "release-key.ts");
const KEY_LINE = /export const RELEASE_PUBLIC_KEY = "([^"]*)";/;

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
const [command, file] = positionals;

/** The raw 32-byte public key in base64url, the form release-key.ts holds, from a public or private key. */
const rawPublic = (key) => (key.type === "public" ? key : createPublicKey(key)).export({ format: "jwk" }).x;

if (command === "generate") {
  const out = resolve(args.out ?? join(homedir(), "hivelive-release-key.pem"));
  if (existsSync(out)) {
    console.error(`${out} already exists. Move it away first, or pass --out.`);
    process.exit(1);
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  // Everything worked out before anything is written, so a failure leaves no stray key behind.
  const source = readFileSync(keyFile, "utf8");
  if (!KEY_LINE.test(source)) throw new Error(`Couldn't find RELEASE_PUBLIC_KEY in ${keyFile}`);
  const updated = source.replace(KEY_LINE, `export const RELEASE_PUBLIC_KEY = "${rawPublic(publicKey)}";`);
  writeFileSync(out, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
  writeFileSync(keyFile, updated);
  console.log(`Private key: ${out}`);
  console.log(`Public key written to ${keyFile}.`);
  console.log("Next: add the file's contents as the repository secret RELEASE_SIGNING_KEY (see the top of this script),");
  console.log("keep a copy offline, and commit release-key.ts.");
} else if (command === "sign" && file) {
  const pem = process.env.RELEASE_SIGNING_KEY;
  if (!pem) throw new Error("RELEASE_SIGNING_KEY (the private key, PEM) isn't set.");
  const key = createPrivateKey(pem);
  const expected = KEY_LINE.exec(readFileSync(keyFile, "utf8"))?.[1];
  if (!expected) throw new Error("release-key.ts has no public key: run `node scripts/release-key.mjs generate` first.");
  if (rawPublic(key) !== expected) throw new Error("RELEASE_SIGNING_KEY doesn't match the public key in release-key.ts.");
  const signature = sign(null, readFileSync(file), key).toString("base64");
  writeFileSync(`${file}.sig`, `${signature}\n`);
  console.log(`Signed ${file} -> ${file}.sig`);
} else {
  console.error("Usage: node scripts/release-key.mjs generate [--out <file>] | sign <SHA256SUMS>");
  process.exit(1);
}
