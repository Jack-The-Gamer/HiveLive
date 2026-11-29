import { z } from "zod";

/** Settings → Updates, and the notice admins see when a newer HiveLive is out (addendum 2, phase D). */
export interface UpdateStatusView {
  /** This server's version. */
  current: string;
  /** Checking happens: the admin switch is on, and the server allows it. */
  enabled: boolean;
  /** UPDATE_CHECK=false on the server: Settings can't turn checking on. */
  disabledByServer: boolean;
  /** The newest published release, when known. */
  latest: { version: string; url: string; publishedAt: string | null } | null;
  /** latest is newer than current. */
  newer: boolean;
  checkedAt: string | null;
  /** Why the last check failed, if it did. */
  error: string | null;
  /** Installing it from inside the app (addendum 4). */
  install: UpdateInstallView;
}

/** How this HiveLive was installed, which decides whether it can update itself (addendum 4). */
export type InstallKind = "windows-installer" | "portable" | "macos-app" | "deb" | "docker" | "source";

export interface UpdateInstallView {
  kind: InstallKind;
  /** HiveLive can download, check and install the newer release itself. */
  canInstall: boolean;
  /** When it can't: why, and how to update instead. */
  manual: string | null;
  /** downloading → installing → (HiveLive restarts on the new version); failed keeps the reason in `error`. */
  state: "idle" | "downloading" | "installing" | "failed";
  /** 0 to 1 while downloading, when the size is known. */
  progress: number | null;
  /** The version being installed. */
  version: string | null;
  error: string | null;
}

export const updateSettingsSchema = z.object({ enabled: z.boolean() });
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

/** The version the admin was shown: installing only goes ahead if it's still the newer release. */
export const updateInstallSchema = z.object({ version: z.string().min(1).max(64) });
export type UpdateInstallInput = z.infer<typeof updateInstallSchema>;

/**
 * Compares versions like 1.2.3, v1.2.3 or 1.2.3-beta.1: >0 when a is newer, <0 when older, 0 when the same.
 * A pre-release comes before its release. Anything unparseable counts as older than everything.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v.trim());
    return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null } : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i]! - y.nums[i]!;
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  // Pre-release identifiers: numbers compare as numbers, and before words.
  const xs = x.pre.split(".");
  const ys = y.pre.split(".");
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    const p = xs[i];
    const q = ys[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
