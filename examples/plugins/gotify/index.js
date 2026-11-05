// Example notification plugin for HiveLive: posts to a Gotify server. Each user fills in the fields declared in
// manifest.json (configFields). The server address is a "url" field, so the plugin may reach that host, after
// the same checks HiveLive applies to webhooks. See examples/plugins/README.md.

module.exports = {
  /**
   * message: { title, body, url } (url: a link into HiveLive, when HIVELIVE_PUBLIC_URL is set).
   * config: { server, token, priority } as the user entered them.
   */
  async send(message, config) {
    const server = config.server.replace(/\/+$/, "");
    const priority = config.priority ? Math.max(0, Math.min(10, Number(config.priority) || 5)) : 5;
    const res = await fetch(`${server}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Gotify-Key": config.token },
      body: JSON.stringify({
        title: message.title,
        message: [message.body, message.url].filter(Boolean).join("\n") || message.title,
        priority,
        extras: message.url ? { "client::notification": { click: { url: message.url } } } : undefined,
      }),
    });
    if (res.status === 401 || res.status === 403) throw new Error("Gotify rejected the application token");
    if (!res.ok) throw new Error(`Gotify answered ${res.status}`);
  },
};
