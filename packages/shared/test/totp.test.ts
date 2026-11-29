import { describe, expect, it } from "vitest";
import { generateTotpSecret, totpCode, verifyTotp } from "../src/node/totp.js";

describe("TOTP", () => {
  it("accepts the current code and the neighboring step, and rejects anything else", () => {
    const secret = generateTotpSecret();
    const now = Date.UTC(2026, 10, 29, 12, 0, 0);
    expect(verifyTotp(secret, totpCode(secret, now), now)).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, now + 30_000), now)).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, now + 90_000), now)).toBe(false);
    expect(verifyTotp(secret, "000000", now)).toBe(false);
    expect(verifyTotp(secret, "nope", now)).toBe(false);
  });
});
