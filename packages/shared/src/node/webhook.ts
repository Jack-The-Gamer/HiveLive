import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { WebhookMessage, WebhookType } from "../notifications.js";

export class WebhookError extends Error {}

/** Loopback, unspecified and link-local (which includes cloud metadata services at 169.254.169.254). */
function isBlockedAddress(address: string): boolean {
  let a = address.toLowerCase();
  // IPv4-mapped IPv6, in either form: ::ffff:127.0.0.1 or ::ffff:7f00:1 (how URL() normalizes it).
  const hex = a.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const [hi, lo] = [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16)];
    a = [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
  }
  a = a.replace(/^::ffff:/, "");
  if (isIP(a) === 4) {
    const [x, y] = a.split(".").map(Number) as [number, number];
    return x === 127 || x === 0 || (x === 169 && y === 254);
  }
  return a === "::1" || a === "::" || a.startsWith("fe80:");
}

/**
 * Checks a webhook URL before HiveLive posts to it. Any signed-in user can set a webhook, so it mustn't be a
 * way to reach the server itself or a cloud metadata endpoint. Addresses on the home network are allowed,
 * since self-hosted ntfy usually lives there. `allowLocalhost` is for tests (and opt-in via env).
 */
export async function checkWebhookUrl(url: string, opts: { allowLocalhost?: boolean } = {}): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new WebhookError("That isn't a valid web address.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new WebhookError("Webhooks must use http:// or https://.");
  if (opts.allowLocalhost) return;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) throw new WebhookError("Webhooks can't point at this server.");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((r) => r.address);
  if (addresses.length === 0) throw new WebhookError(`Couldn't find ${host}.`);
  if (addresses.some(isBlockedAddress)) throw new WebhookError("Webhooks can't point at this server or link-local addresses.");
}

/** RFC 2047 encoding, so ntfy accepts non-ASCII titles in a header. */
const headerValue = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);

/** Posts a notification to a Discord webhook, an ntfy topic, or any URL as JSON. */
export async function sendWebhook(
  type: WebhookType,
  url: string,
  message: WebhookMessage,
  opts: { allowLocalhost?: boolean; fetch?: typeof fetch } = {},
): Promise<void> {
  await checkWebhookUrl(url, opts);
  const doFetch = opts.fetch ?? fetch;
  let init: RequestInit;
  if (type === "discord") {
    const content = [`**${message.title}**`, message.body, message.url].filter(Boolean).join("\n").slice(0, 2000);
    init = { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, username: "HiveLive" }) };
  } else if (type === "ntfy") {
    const headers: Record<string, string> = { Title: headerValue(message.title), Tags: "tv" };
    if (message.url) headers.Click = message.url;
    init = { headers, body: message.body ?? message.title };
  } else {
    init = { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "hivelive", ...message }) };
  }
  let res: Response;
  try {
    // No redirects: they could lead somewhere the check above would have refused.
    res = await doFetch(url, { ...init, method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch (err) {
    throw new WebhookError(`Couldn't reach the webhook: ${(err as Error).message}`);
  }
  if (!res.ok) throw new WebhookError(`The webhook answered ${res.status}.`);
}
