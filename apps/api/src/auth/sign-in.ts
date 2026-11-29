import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@hivelive/db";
import type { KeyValueStore } from "@hivelive/runtime";
import { SIGN_IN_ATTEMPTS, SIGN_IN_LOCK_MINUTES } from "@hivelive/shared";
import { generateTotpSecret, verifyTotp, type SecretBox } from "@hivelive/shared/node";
import { HttpError } from "../lib/errors.js";

export const TOTP_PENDING_COOKIE = "hl_totp";
const PENDING_SECONDS = 5 * 60;
const SETUP_SECONDS = 10 * 60;
const LOCK_MS = SIGN_IN_LOCK_MINUTES * 60_000;
const RECOVERY_ALPHABET = "abcdefghijkmnopqrstuvwxyz23456789";

type Account = { id: string; failedSignIns: number; lockedUntil: Date | null; totpSecret: string | null; recoveryCodes: string | null };

export function isLocked(user: { lockedUntil: Date | null }, now = Date.now()): boolean {
  return user.lockedUntil != null && user.lockedUntil.getTime() > now;
}

/** Counts a wrong password or code. The fifth one locks the account and returns true. */
export async function noteSignInFailure(prisma: PrismaClient, user: { id: string; failedSignIns: number }): Promise<boolean> {
  const failed = user.failedSignIns + 1;
  if (failed >= SIGN_IN_ATTEMPTS) {
    await prisma.user.update({ where: { id: user.id }, data: { failedSignIns: 0, lockedUntil: new Date(Date.now() + LOCK_MS) } });
    return true;
  }
  await prisma.user.update({ where: { id: user.id }, data: { failedSignIns: failed } });
  return false;
}

export async function clearSignInFailures(prisma: PrismaClient, userId: string): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { failedSignIns: 0, lockedUntil: null } });
}

export function lockedError(): HttpError {
  return new HttpError(429, "ACCOUNT_LOCKED", `Too many sign-in attempts. Try again in ${SIGN_IN_LOCK_MINUTES} minutes.`);
}

/** Remembers a password that matched, until the code arrives. Returns the cookie token. */
export async function beginTotp(kv: KeyValueStore, userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await kv.set(pendingKey(token), userId, PENDING_SECONDS);
  return token;
}

export async function takeTotpPending(kv: KeyValueStore, token: string | undefined): Promise<string | null> {
  if (!token) return null;
  const userId = await kv.get(pendingKey(token));
  return userId;
}

export async function endTotpPending(kv: KeyValueStore, token: string): Promise<void> {
  await kv.del(pendingKey(token));
}

/** A secret waiting for the user to confirm a code. Returns the plaintext secret. */
export async function startTotpSetup(kv: KeyValueStore, secrets: SecretBox, userId: string): Promise<string> {
  const secret = generateTotpSecret();
  await kv.set(setupKey(userId), secrets.encrypt(secret), SETUP_SECONDS);
  return secret;
}

export async function pendingTotpSecret(kv: KeyValueStore, secrets: SecretBox, userId: string): Promise<string | null> {
  const sealed = await kv.get(setupKey(userId));
  if (!sealed) return null;
  try {
    return secrets.decrypt(sealed);
  } catch {
    return null;
  }
}

export async function clearTotpSetup(kv: KeyValueStore, userId: string): Promise<void> {
  await kv.del(setupKey(userId));
}

/** Eight one-time codes, plus the hashes to store. */
export function createRecoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: 8 }, () => {
    const bytes = randomBytes(8);
    return Array.from(bytes, (b) => RECOVERY_ALPHABET.charAt(b % RECOVERY_ALPHABET.length)).join("");
  });
  return { codes, hashes: codes.map(recoveryHash) };
}

/** True when `code` is a current authenticator code or an unused recovery code. Recovery codes are consumed. */
export async function acceptSecondFactor(prisma: PrismaClient, secrets: SecretBox, user: Account, code: string): Promise<boolean> {
  if (!user.totpSecret) return false;
  let secret: string;
  try {
    secret = secrets.decrypt(user.totpSecret);
  } catch {
    return false;
  }
  if (verifyTotp(secret, code)) return true;
  const hashes = readHashes(user.recoveryCodes);
  const hash = recoveryHash(code);
  const index = hashes.indexOf(hash);
  if (index < 0) return false;
  hashes.splice(index, 1);
  await prisma.user.update({ where: { id: user.id }, data: { recoveryCodes: JSON.stringify(hashes) } });
  return true;
}

function recoveryHash(code: string): string {
  const normalized = code.replace(/[\s-]/g, "").toLowerCase();
  return createHash("sha256").update(normalized).digest("hex");
}

function readHashes(stored: string | null): string[] {
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function pendingKey(token: string): string {
  return `hl:totp-pending:${createHash("sha256").update(token).digest("hex")}`;
}

function setupKey(userId: string): string {
  return `hl:totp-setup:${userId}`;
}
