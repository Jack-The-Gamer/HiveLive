import { describe, expect, it } from "vitest";
import { checkWebhookUrl, sendWebhook } from "../src/node/webhook.js";

describe("checkWebhookUrl", () => {
  it.each([
    "http://127.0.0.1:8080/hook",
    "http://localhost/hook",
    "http://[::1]/hook",
    "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0/",
    "http://[::ffff:127.0.0.1]/",
  ])("refuses %s", async (url) => {
    await expect(checkWebhookUrl(url)).rejects.toThrow(/can't point at this server/);
  });

  it("allows the home network (self-hosted ntfy) and public hosts by IP", async () => {
    await expect(checkWebhookUrl("http://192.168.1.20:8080/hivelive")).resolves.toBeUndefined();
    await expect(checkWebhookUrl("https://93.184.215.14/hook")).resolves.toBeUndefined();
  });

  it("rejects other schemes, and allows localhost only when asked", async () => {
    await expect(checkWebhookUrl("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(checkWebhookUrl("http://127.0.0.1/hook", { allowLocalhost: true })).resolves.toBeUndefined();
  });
});

describe("sendWebhook", () => {
  const capture = () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchMock = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    return { calls, fetchMock };
  };
  const message = { title: "Frieren S01E05 is out", body: "Phantoms of the Dead", url: "https://hl.example/search?q=x" };

  it("formats Discord, ntfy and JSON messages", async () => {
    const { calls, fetchMock } = capture();
    await sendWebhook("discord", "https://192.168.1.2/d", message, { fetch: fetchMock });
    await sendWebhook("ntfy", "https://192.168.1.2/n", { ...message, title: "葬送のフリーレン S01E05" }, { fetch: fetchMock });
    await sendWebhook("json", "https://192.168.1.2/j", message, { fetch: fetchMock });

    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      content: "**Frieren S01E05 is out**\nPhantoms of the Dead\nhttps://hl.example/search?q=x",
      username: "HiveLive",
    });
    const ntfy = calls[1]!.init.headers as Record<string, string>;
    expect(ntfy.Title).toMatch(/^=\?UTF-8\?B\?.+\?=$/); // non-ASCII titles are encoded for the header
    expect(ntfy.Click).toBe(message.url);
    expect(calls[1]!.init.body).toBe("Phantoms of the Dead");
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ source: "hivelive", ...message });
    expect(calls.every((c) => c.init.method === "POST" && c.init.redirect === "error")).toBe(true);
  });
});
