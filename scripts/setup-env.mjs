// Creates an env file from its example with fresh random secrets. Never overwrites an existing file.
//   node scripts/setup-env.mjs            → .env         (development)
//   node scripts/setup-env.mjs --docker   → docker/.env  (production Docker stack)
// Works the same on Windows, macOS and Linux (no openssl or shell tricks needed).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const docker = process.argv.includes("--docker");
const dir = docker ? "../docker/" : "../";
const target = new URL(`${dir}.env`, import.meta.url);
const example = new URL(`${dir}.env.example`, import.meta.url);
const name = docker ? "docker/.env" : ".env";

if (existsSync(target)) {
  console.log(`${name} already exists, leaving it alone.`);
  process.exit(0);
}

const dbPassword = randomBytes(18).toString("base64url");
const masterKey = randomBytes(32).toString("base64");

const contents = readFileSync(example, "utf8")
  .replaceAll("change-me", dbPassword)
  .replace(/^HIVELIVE_MASTER_KEY=.*$/m, `HIVELIVE_MASTER_KEY=${masterKey}`);

writeFileSync(target, contents);
console.log(`Created ${name} with fresh secrets.`);
if (docker) console.log("Back up HIVELIVE_MASTER_KEY: without it, stored API keys and passwords can't be decrypted.");
