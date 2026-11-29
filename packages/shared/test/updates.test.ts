import { describe, expect, it } from "vitest";
import { compareVersions } from "../src/updates.js";

describe("compareVersions", () => {
  it("orders releases", () => {
    expect(compareVersions("1.3.0", "1.2.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("2.0.0", "10.0.0")).toBeLessThan(0);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
  });

  it("puts pre-releases before their release", () => {
    expect(compareVersions("1.2.0-beta.1", "1.2.0")).toBeLessThan(0);
    expect(compareVersions("1.2.0-beta.10", "1.2.0-beta.9")).toBeGreaterThan(0);
    expect(compareVersions("1.2.0-rc.1", "1.2.0-beta.3")).toBeGreaterThan(0);
    expect(compareVersions("1.2.0-1", "1.2.0-alpha")).toBeLessThan(0);
    expect(compareVersions("1.2.0+build.5", "1.2.0")).toBe(0);
  });

  it("treats something unreadable as older", () => {
    expect(compareVersions("1.0.0", "unknown")).toBeGreaterThan(0);
    expect(compareVersions("nightly", "0.0.1")).toBeLessThan(0);
  });
});
