import { isPluginType, pluginIdOf, type WebhookMessage, type WebhookType } from "@hivelive/shared";
import { sendWebhook, WebhookError } from "@hivelive/shared/node";
import { checkPluginConfig, urlFieldHosts } from "./config.js";
import { PluginError, type PluginManager } from "./manager.js";

/**
 * Sends a notification to a user's channel: a built-in webhook (Discord, ntfy, JSON), or a notification plugin
 * (blueprint §11) with the settings they filled in. `payload` is the webhook URL, or the plugin settings as JSON.
 * Throws WebhookError with a readable message on failure.
 */
export async function deliverNotification(
  plugins: PluginManager | null,
  type: string,
  payload: string,
  message: WebhookMessage,
  opts: { allowLocalhost?: boolean } = {},
): Promise<void> {
  if (!isPluginType(type)) {
    await sendWebhook(type as WebhookType, payload, message, opts);
    return;
  }
  const id = pluginIdOf(type);
  const manifest = plugins ? await plugins.manifest(id) : null;
  if (!plugins || !manifest || manifest.kind !== "notification") throw new WebhookError("That notification plugin isn't installed");
  let config: Record<string, string>;
  try {
    config = JSON.parse(payload) as Record<string, string>;
  } catch {
    throw new WebhookError("The saved plugin settings can't be read. Set it up again.");
  }
  const problem = checkPluginConfig(manifest, config);
  if (problem) throw new WebhookError(problem);
  try {
    // Addresses typed into the plugin's settings may be contacted, but get the same checks as webhooks.
    await plugins.call(id, "send", [message, config], { extraHosts: urlFieldHosts(manifest, config), guardExtraHosts: true });
  } catch (err) {
    if (err instanceof PluginError) throw new WebhookError(err.disabled ? `${manifest.name} was switched off: ${err.message}` : err.message);
    throw err;
  }
}
