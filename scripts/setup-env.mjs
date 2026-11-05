// Creates .env from .env.example with random secrets. Never overwrites an existing .env.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const target = new URL("../.env", import.meta.url);
const example = new URL("../.env.example", import.meta.url);

if (existsSync(target)) {
  console.log(".env already exists, leaving it alone.");
  process.exit(0);
}

const dbPassword = randomBytes(18).toString("base64url");
const masterKey = randomBytes(32).toString("base64");

const contents = readFileSync(example, "utf8")
  .replaceAll("change-me", dbPassword)
  .replace(/^HIVELIVE_MASTER_KEY=.*$/m, `HIVELIVE_MASTER_KEY=${masterKey}`);

writeFileSync(target, contents);
console.log("Created .env with fresh secrets.");
