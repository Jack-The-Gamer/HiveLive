/**
 * The public half of HiveLive's release signing key (addendum 4): Ed25519, the raw 32 bytes in base64url.
 * In-app updates only install files listed in a SHA256SUMS signed by its private half. Empty means this build
 * can't check downloads, so it doesn't update itself.
 *
 * Set by `node scripts/release-key.mjs generate`; forks can use their own with UPDATE_PUBLIC_KEY.
 */
export const RELEASE_PUBLIC_KEY = "lqlAoVtybqGpfOAy_QUqRj_91_2otgmMzPr9Zv7cbew";
