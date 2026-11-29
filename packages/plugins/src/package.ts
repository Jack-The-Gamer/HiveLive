import { unzipSync } from "fflate";
import { pluginManifestSchema, type PluginManifest } from "@hivelive/shared";

/** A plugin upload that can't be installed; the message says why, for the admin. */
export class PluginPackageError extends Error {}

/** Biggest .zip HiveLive accepts (a plugin is a manifest and a script or two). */
export const MAX_PLUGIN_ZIP_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 50;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;

/** Plain relative paths only: no "..", no leading "/", no backslashes or drive letters. */
const SAFE_PATH = /^[\w.-]+(\/[\w.-]+)*$/;
/** What a plugin folder may hold: its code, its manifest and its docs. */
const ALLOWED_FILE = /(\.(c?js|mjs|json|md|txt)|(^|\/)(readme|license|licence|notice|changelog))$/i;
/** Clutter zip tools add, skipped quietly. */
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

export interface PluginPackage {
  manifest: PluginManifest;
  /** Paths relative to the plugin folder. */
  files: Map<string, Uint8Array>;
}

/**
 * Reads an uploaded plugin .zip, without writing anything: `manifest.json` (and the entry it names) at the top, or
 * inside a single folder (what zipping a plugin's folder gives). Rejects anything that isn't plainly a plugin:
 * unsafe paths, other file types, too many or too large files, a bad manifest.
 */
export function readPluginPackage(zip: Uint8Array): PluginPackage {
  if (zip.length > MAX_PLUGIN_ZIP_BYTES) throw new PluginPackageError("That file is too big for a plugin (2 MB at most).");
  let entries: Record<string, Uint8Array>;
  let count = 0;
  let total = 0;
  try {
    entries = unzipSync(zip, {
      filter(file) {
        if (file.name.endsWith("/") || JUNK.test(file.name)) return false;
        if (!SAFE_PATH.test(file.name) || file.name.split("/").some((part) => part === "." || part === "..")) {
          throw new PluginPackageError(`The zip has a file with a path HiveLive won't unpack: ${file.name}`);
        }
        if (!ALLOWED_FILE.test(file.name)) {
          throw new PluginPackageError(`A plugin can only contain .js, .json, .md and .txt files (found ${file.name}).`);
        }
        if (++count > MAX_FILES) throw new PluginPackageError(`A plugin can have at most ${MAX_FILES} files.`);
        total += file.originalSize;
        if (total > MAX_TOTAL_BYTES) throw new PluginPackageError("The plugin is too big once unpacked (5 MB at most).");
        return true;
      },
    });
  } catch (err) {
    if (err instanceof PluginPackageError) throw err;
    throw new PluginPackageError("That isn't a valid .zip file.");
  }
  // Sizes in the zip's directory can't be trusted; check what actually came out.
  if (Object.values(entries).reduce((n, b) => n + b.length, 0) > MAX_TOTAL_BYTES) {
    throw new PluginPackageError("The plugin is too big once unpacked (5 MB at most).");
  }

  const names = Object.keys(entries);
  let root = "";
  if (!names.includes("manifest.json")) {
    const top = new Set(names.map((n) => n.split("/")[0]));
    const [only] = top;
    if (top.size !== 1 || !names.includes(`${only}/manifest.json`)) {
      throw new PluginPackageError("No manifest.json at the top of the zip (or inside its one folder).");
    }
    root = `${only}/`;
  }

  const files = new Map<string, Uint8Array>();
  for (const [name, bytes] of Object.entries(entries)) files.set(name.slice(root.length), bytes);

  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(files.get("manifest.json")));
  } catch (err) {
    throw new PluginPackageError(`manifest.json isn't valid JSON (${(err as Error).message}).`);
  }
  const parsed = pluginManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PluginPackageError(`manifest.json: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  }
  if (!files.has(parsed.data.entry)) throw new PluginPackageError(`The entry file ${parsed.data.entry} isn't in the zip.`);
  return { manifest: parsed.data, files };
}
