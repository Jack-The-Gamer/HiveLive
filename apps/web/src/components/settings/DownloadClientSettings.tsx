import { useState, type FormEvent } from "react";
import {
  DOWNLOAD_CLIENT_LABELS,
  DOWNLOAD_CLIENT_TYPES,
  downloadClientInputSchema,
  issuesToFields,
  type DownloadClientInput,
  type DownloadClientType,
} from "@hivelive/shared";
import { Button, FormAlert, SelectField, Switch, TextField } from "../ui";
import { useDownloadClientSettings, useRemoveDownloadClient, useSaveDownloadClient } from "../../hooks/useDownloads";
import { api, ApiError } from "../../lib/api";

type Status = { kind: "idle" } | { kind: "ok"; text: string } | { kind: "error"; text: string };
type ExternalType = Exclude<DownloadClientType, "builtin">;

/** What differs between external clients in this form. */
const COPY: Record<ExternalType, { setup: string; urlLabel: string; urlPlaceholder: string; noLogin: string }> = {
  qbittorrent: {
    setup: "Turn on its Web UI under Tools → Options → Web UI.",
    urlLabel: "qBittorrent Web UI URL",
    urlPlaceholder: "http://localhost:8080",
    noLogin: "Leave blank if qBittorrent skips login for this machine.",
  },
  transmission: {
    setup: "Turn on remote access under Edit → Preferences → Remote (or rpc-enabled in its settings.json).",
    urlLabel: "Transmission address",
    urlPlaceholder: "http://localhost:9091",
    noLogin: "Leave blank if Transmission doesn't ask for one (its default).",
  },
};

const optionLabel = (t: DownloadClientType) => (t === "builtin" ? "Built in (recommended)" : DOWNLOAD_CLIENT_LABELS[t]);

export function DownloadClientSettings() {
  const { data, isPending } = useDownloadClientSettings();
  const save = useSaveDownloadClient();
  const remove = useRemoveDownloadClient();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [testing, setTesting] = useState(false);
  const client = data?.client ?? null;
  const builtin = data?.builtin ?? { available: false, defaultSavePath: "" };
  /** What's in use now: the saved client, or the built-in one when none is saved. */
  const current: DownloadClientType | null = client?.type ?? (builtin.available ? "builtin" : null);
  const [type, setType] = useState<DownloadClientType>("qbittorrent");
  // Follow what's in use once it loads (and after saving or disconnecting).
  const [loaded, setLoaded] = useState<DownloadClientType | null>(null);
  const [mapPort, setMapPort] = useState(false);
  if (data && current && loaded !== current) {
    setLoaded(current);
    setType(current);
    setMapPort(client?.type === current && client.mapPort);
  }
  const types = DOWNLOAD_CLIENT_TYPES.filter((t) => t !== "builtin" || builtin.available || client?.type === "builtin");
  const isBuiltin = type === "builtin";
  const name = DOWNLOAD_CLIENT_LABELS[type];
  const copy = isBuiltin ? null : COPY[type];
  const saved = client?.type === type ? client : null;

  function read(form: HTMLFormElement): DownloadClientInput | null {
    const f = new FormData(form);
    const text = (key: string) => String(f.get(key) ?? "");
    const parsed = downloadClientInputSchema.safeParse(
      isBuiltin
        ? {
            type,
            savePath: text("savePath"),
            downloadLimitKib: text("downloadLimitKib"),
            uploadLimitKib: text("uploadLimitKib"),
            seedRatio: text("seedRatio"),
            seedHours: text("seedHours"),
            maxActive: text("maxActive"),
            mapPort,
          }
        : {
            type,
            baseUrl: f.get("baseUrl") || undefined,
            username: text("username"),
            // Blank keeps the saved password. (Without a username it isn't used anyway.)
            // Switching clients drops the old client's password unless a new one is typed.
            password: text("password") || (client?.hasPassword && client.type === type ? undefined : ""),
            savePath: text("savePath"),
            remotePath: text("remotePath"),
            localPath: text("localPath"),
          },
    );
    if (!parsed.success) {
      setFields(issuesToFields(parsed.error.issues));
      return null;
    }
    if (Boolean(parsed.data.remotePath) !== Boolean(parsed.data.localPath)) {
      setFields({ [parsed.data.remotePath ? "localPath" : "remotePath"]: "Fill in both paths, or neither" });
      return null;
    }
    setFields({});
    return parsed.data;
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const action = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
    const input = read(e.currentTarget);
    if (!input) return;

    setTesting(true);
    try {
      const { version } = await api.downloadClient.test(input);
      setStatus({ kind: "ok", text: isBuiltin ? "The download folder is ready." : `Connected to ${name} ${version}.` });
    } catch (err) {
      setStatus({ kind: "error", text: err instanceof ApiError ? err.message : "Couldn't reach the server" });
      if (action !== "force") return;
    } finally {
      setTesting(false);
    }
    if (action === "test") return;
    save.mutate(input, {
      onSuccess: () => setStatus((s) => (s.kind === "ok" ? { kind: "ok", text: `${s.text} Saved.` } : { kind: "ok", text: "Saved." })),
    });
  }

  return (
    <section aria-labelledby="client-heading" className="space-y-4">
      <div>
        <h2 id="client-heading" className="text-lg font-semibold">
          Download client
        </h2>
        <p className="text-sm text-zinc-400">
          {isBuiltin
            ? "HiveLive downloads and seeds torrents itself, so there's nothing else to install. To keep its traffic on a VPN, choose the VPN's connection under Network connection for torrents."
            : `HiveLive hands downloads to ${name}, which does the downloading and seeding. ${copy!.setup}`}
        </p>
      </div>

      {isPending ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : (
        // key: re-mount with saved values after loading/saving, and when switching clients.
        <form
          key={`${type}|${saved ? JSON.stringify(saved) : "new"}`}
          onSubmit={onSubmit}
          noValidate
          className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5"
        >
          <SelectField
            label="Client"
            value={type}
            onChange={(e) => {
              setType(e.target.value as DownloadClientType);
              setStatus({ kind: "idle" });
              setFields({});
            }}
          >
            {types.map((t) => (
              <option key={t} value={t}>
                {optionLabel(t)}
              </option>
            ))}
          </SelectField>

          {isBuiltin ? (
            <>
              {!builtin.available && (
                <FormAlert>
                  The built-in client isn't running: HiveLive's API and worker run as separate processes here, and it needs
                  them together. Choose qBittorrent or Transmission, or run HiveLive as one process.
                </FormAlert>
              )}
              <TextField
                label="Save to (optional)"
                name="savePath"
                placeholder={builtin.defaultSavePath}
                defaultValue={saved?.savePath ?? ""}
                hint="A folder on this server. Keep it on the same drive as the library, so finished files are linked rather than copied."
                error={fields.savePath}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  label="Download limit (KiB/s)"
                  name="downloadLimitKib"
                  inputMode="numeric"
                  placeholder="Unlimited"
                  defaultValue={saved?.downloadLimitKib ?? ""}
                  error={fields.downloadLimitKib}
                />
                <TextField
                  label="Upload limit (KiB/s)"
                  name="uploadLimitKib"
                  inputMode="numeric"
                  placeholder="Unlimited"
                  defaultValue={saved?.uploadLimitKib ?? ""}
                  hint="Covers seeding and streaming too."
                  error={fields.uploadLimitKib}
                />
                <TextField
                  label="Seed until ratio"
                  name="seedRatio"
                  inputMode="decimal"
                  placeholder="Keep seeding"
                  defaultValue={saved?.seedRatio ?? ""}
                  hint="2 uploads twice the torrent's size, then pauses. A title shared to the people's library keeps seeding."
                  error={fields.seedRatio}
                />
                <TextField
                  label="Seed for hours"
                  name="seedHours"
                  inputMode="numeric"
                  placeholder="Keep seeding"
                  defaultValue={saved?.seedHours ?? ""}
                  hint="Pauses this long after the download finishes. Either this or the ratio is enough."
                  error={fields.seedHours}
                />
                <TextField
                  label="Downloads at once"
                  name="maxActive"
                  inputMode="numeric"
                  placeholder="No cap"
                  defaultValue={saved?.maxActive ?? ""}
                  hint="Further downloads wait, and start when one finishes."
                  error={fields.maxActive}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="font-medium">Open a port on the router</p>
                  <p className="text-sm text-zinc-400">
                    Asks the router, with UPnP or NAT-PMP, to forward the incoming peer port. Leave this off if you forward the port yourself, or if you don't want one opened.
                  </p>
                </div>
                <Switch checked={mapPort} onChange={setMapPort} label="Open a port on the router" />
              </div>
            </>
          ) : (
            <>
              <TextField
                label={copy!.urlLabel}
                name="baseUrl"
                type="url"
                placeholder={copy!.urlPlaceholder}
                defaultValue={saved?.baseUrl ?? ""}
                error={fields.baseUrl}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  label="Username"
                  name="username"
                  autoComplete="off"
                  defaultValue={saved?.username ?? ""}
                  hint={copy!.noLogin}
                  error={fields.username}
                />
                <TextField
                  label="Password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  placeholder={saved?.hasPassword ? "Saved. Leave blank to keep" : ""}
                  error={fields.password}
                />
              </div>
              <TextField
                label="Save to (optional)"
                name="savePath"
                placeholder={`${name}'s default folder`}
                defaultValue={saved?.savePath ?? ""}
                hint={`A folder path as ${name} sees it, e.g. /downloads or D:\\Downloads.`}
                error={fields.savePath}
              />

              <details className="rounded-lg border border-zinc-800 p-3" open={Boolean(saved?.remotePath)}>
                <summary className="cursor-pointer text-sm font-medium text-zinc-300">Path mapping (advanced)</summary>
                <p className="mt-2 text-xs text-zinc-500">
                  Only needed if {name} runs in Docker or on another machine, so it reports paths HiveLive can't open.
                  Example: {name} says <code>/downloads</code>, HiveLive sees the same folder as <code>D:\Torrents</code>.
                </p>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <TextField
                    label={`${name}'s path`}
                    name="remotePath"
                    placeholder="/downloads"
                    defaultValue={saved?.remotePath ?? ""}
                    error={fields.remotePath}
                  />
                  <TextField
                    label="Same folder on this machine"
                    name="localPath"
                    placeholder="D:\Torrents"
                    defaultValue={saved?.localPath ?? ""}
                    error={fields.localPath}
                  />
                </div>
              </details>
            </>
          )}

          {status.kind === "ok" && (
            <p role="status" className="text-sm text-emerald-300">
              {status.text}
            </p>
          )}
          {status.kind === "error" && <FormAlert>{status.text}</FormAlert>}
          {save.error && <FormAlert>{save.error.message}</FormAlert>}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {client && client.type !== "builtin" && (
                <Button
                  type="button"
                  variant="danger"
                  disabled={remove.isPending}
                  onClick={() => {
                    const after = builtin.available ? " HiveLive's built-in client takes over new downloads." : "";
                    if (window.confirm(`Disconnect ${DOWNLOAD_CLIENT_LABELS[client.type]}? Existing downloads keep running there.${after}`)) {
                      remove.mutate(undefined, { onSuccess: () => setStatus({ kind: "idle" }) });
                    }
                  }}
                >
                  Disconnect
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              {!isBuiltin && (
                <Button type="submit" value="test" variant="secondary" disabled={testing}>
                  {testing ? "Testing…" : "Test connection"}
                </Button>
              )}
              {status.kind === "error" && !isBuiltin ? (
                <Button type="submit" value="force" variant="secondary" disabled={save.isPending}>
                  Save anyway
                </Button>
              ) : (
                <Button type="submit" value="save" disabled={testing || save.isPending}>
                  {save.isPending ? "Saving…" : "Save"}
                </Button>
              )}
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
