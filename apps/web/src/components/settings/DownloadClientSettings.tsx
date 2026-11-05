import { useState, type FormEvent } from "react";
import { downloadClientInputSchema, issuesToFields, type DownloadClientInput } from "@hivelive/shared";
import { Button, FormAlert, TextField } from "../ui";
import { useDownloadClientSettings, useRemoveDownloadClient, useSaveDownloadClient } from "../../hooks/useDownloads";
import { api, ApiError } from "../../lib/api";

type Status = { kind: "idle" } | { kind: "ok"; text: string } | { kind: "error"; text: string };

export function DownloadClientSettings() {
  const { data, isPending } = useDownloadClientSettings();
  const save = useSaveDownloadClient();
  const remove = useRemoveDownloadClient();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [testing, setTesting] = useState(false);
  const client = data?.client ?? null;

  function read(form: HTMLFormElement): DownloadClientInput | null {
    const f = new FormData(form);
    const password = String(f.get("password") ?? "");
    const parsed = downloadClientInputSchema.safeParse({
      type: "qbittorrent",
      baseUrl: f.get("baseUrl"),
      username: String(f.get("username") ?? ""),
      // Blank keeps the saved password. (Without a username it isn't used anyway.)
      password: password || (client?.hasPassword ? undefined : ""),
      savePath: String(f.get("savePath") ?? ""),
      remotePath: String(f.get("remotePath") ?? ""),
      localPath: String(f.get("localPath") ?? ""),
    });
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
      setStatus({ kind: "ok", text: `Connected to qBittorrent ${version}.` });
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
          HiveLive hands downloads to your qBittorrent, which does the downloading and seeding. Turn on its Web UI under
          Tools → Options → Web UI.
        </p>
      </div>

      {isPending ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : (
        // key: re-mount with saved values after loading/saving.
        <form
          key={client ? `${client.baseUrl}|${client.username}|${client.savePath}|${client.remotePath}|${client.localPath}` : "new"}
          onSubmit={onSubmit}
          noValidate
          className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5"
        >
          <TextField
            label="qBittorrent Web UI URL"
            name="baseUrl"
            type="url"
            placeholder="http://localhost:8080"
            defaultValue={client?.baseUrl ?? ""}
            error={fields.baseUrl}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label="Username"
              name="username"
              autoComplete="off"
              defaultValue={client?.username ?? ""}
              hint="Leave blank if qBittorrent skips login for this machine."
              error={fields.username}
            />
            <TextField
              label="Password"
              name="password"
              type="password"
              autoComplete="new-password"
              placeholder={client?.hasPassword ? "Saved. Leave blank to keep" : ""}
              error={fields.password}
            />
          </div>
          <TextField
            label="Save to (optional)"
            name="savePath"
            placeholder="qBittorrent's default folder"
            defaultValue={client?.savePath ?? ""}
            hint="A folder path as qBittorrent sees it, e.g. /downloads or D:\Downloads."
            error={fields.savePath}
          />

          <details className="rounded-lg border border-zinc-800 p-3" open={Boolean(client?.remotePath)}>
            <summary className="cursor-pointer text-sm font-medium text-zinc-300">Path mapping (advanced)</summary>
            <p className="mt-2 text-xs text-zinc-500">
              Only needed if qBittorrent runs in Docker or on another machine, so it reports paths HiveLive can't open.
              Example: qBittorrent says <code>/downloads</code>, HiveLive sees the same folder as <code>D:\Torrents</code>.
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <TextField
                label="qBittorrent's path"
                name="remotePath"
                placeholder="/downloads"
                defaultValue={client?.remotePath ?? ""}
                error={fields.remotePath}
              />
              <TextField
                label="Same folder on this machine"
                name="localPath"
                placeholder="D:\Torrents"
                defaultValue={client?.localPath ?? ""}
                error={fields.localPath}
              />
            </div>
          </details>

          {status.kind === "ok" && (
            <p role="status" className="text-sm text-emerald-300">
              {status.text}
            </p>
          )}
          {status.kind === "error" && <FormAlert>{status.text}</FormAlert>}
          {save.error && <FormAlert>{save.error.message}</FormAlert>}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {client && (
                <Button
                  type="button"
                  variant="danger"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (window.confirm("Disconnect qBittorrent? Existing downloads keep running in qBittorrent.")) {
                      remove.mutate(undefined, { onSuccess: () => setStatus({ kind: "idle" }) });
                    }
                  }}
                >
                  Disconnect
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="submit" value="test" variant="secondary" disabled={testing}>
                {testing ? "Testing…" : "Test connection"}
              </Button>
              {status.kind === "error" ? (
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
