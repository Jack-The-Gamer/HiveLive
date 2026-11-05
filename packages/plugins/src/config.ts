import type { PluginManifest } from "@hivelive/shared";

/** Problems with a user's settings for a notification plugin, or null if they're fine. */
export function checkPluginConfig(manifest: PluginManifest, config: Record<string, string>): string | null {
  const fields = new Map(manifest.configFields.map((f) => [f.key, f]));
  for (const key of Object.keys(config)) if (!fields.has(key)) return `${manifest.name} has no setting called "${key}"`;
  for (const f of manifest.configFields) {
    const value = config[f.key]?.trim() ?? "";
    if (!value) {
      if (f.required) return `Fill in ${f.label}`;
      continue;
    }
    if (f.type === "url" && !/^https?:\/\/[^\s/]+/i.test(value)) return `${f.label} must be a full http:// or https:// address`;
  }
  return null;
}

/** Hosts named by a plugin's URL settings: the plugin may reach them (checked like webhooks). */
export function urlFieldHosts(manifest: PluginManifest, config: Record<string, string>): string[] {
  return manifest.configFields.flatMap((f) => {
    if (f.type !== "url" || !config[f.key]) return [];
    try {
      return [new URL(config[f.key]!).host.toLowerCase()];
    } catch {
      return [];
    }
  });
}
