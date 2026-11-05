import { CheckCircle2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { LANGUAGES, type SubtitleSettingsInput } from "@hivelive/shared";
import { Button, CheckboxField, FormAlert, TextField } from "../ui";
import { useRemoveSubtitleSettings, useSaveSubtitleSettings, useSubtitleSettings } from "../../hooks/useSubtitles";

export function SubtitleSettings() {
  const { data } = useSubtitleSettings();
  const save = useSaveSubtitleSettings();
  const remove = useRemoveSubtitleSettings();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const configured = data?.configured ?? false;

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const languages = String(f.get("languages") ?? "")
      .toLowerCase()
      .split(/[\s,]+/)
      .filter(Boolean);
    const unknown = languages.filter((l) => !LANGUAGES[l] || l === "und");
    if (languages.length === 0 || unknown.length) {
      setError(unknown.length ? `Unknown language code: ${unknown.join(", ")}. Use two letters, e.g. en, fr, es.` : "Pick at least one language.");
      return;
    }
    const apiKey = String(f.get("apiKey") ?? "").trim();
    const input: SubtitleSettingsInput = {
      languages,
      autoDownload: f.get("autoDownload") === "on",
      username: String(f.get("username") ?? "").trim(),
      ...(apiKey ? { apiKey } : {}),
      ...(f.get("password") ? { password: String(f.get("password")) } : {}),
    };
    setError(null);
    setSaved(false);
    save.mutate(input, {
      onSuccess: () => {
        setSaved(true);
        (form.elements.namedItem("apiKey") as HTMLInputElement).value = "";
        (form.elements.namedItem("password") as HTMLInputElement).value = "";
      },
    });
  }

  return (
    <section aria-labelledby="subtitles-heading" className="space-y-4">
      <div>
        <h2 id="subtitles-heading" className="text-lg font-semibold">
          Subtitles
        </h2>
        <p className="text-sm text-zinc-400">
          Subtitle files that come with a download are kept automatically. To search for more from the player, add a free
          OpenSubtitles API key: sign up at opensubtitles.com, then Profile → API consumers.
        </p>
      </div>

      <form
        key={data ? `${data.username}|${data.languages.join()}|${data.autoDownload}` : "loading"}
        onSubmit={onSubmit}
        noValidate
        className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5"
      >
        {configured && (
          <p className="flex items-center gap-2 text-sm text-zinc-300">
            <CheckCircle2 className="size-4 text-emerald-400" aria-hidden="true" /> OpenSubtitles is connected.
          </p>
        )}
        <TextField
          label="OpenSubtitles API key"
          name="apiKey"
          type="password"
          autoComplete="off"
          placeholder={configured ? "Saved. Leave blank to keep" : ""}
          hint="Tested before saving. Stored encrypted and never shown again."
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Username (optional)"
            name="username"
            autoComplete="off"
            defaultValue={data?.username ?? ""}
            hint="Logging in raises the daily download limit."
          />
          <TextField
            label="Password"
            name="password"
            type="password"
            autoComplete="new-password"
            placeholder={data?.username ? "Saved. Leave blank to keep" : ""}
          />
        </div>
        <TextField
          label="Languages, in order of preference"
          name="languages"
          defaultValue={(data?.languages ?? ["en"]).join(", ")}
          hint="Two-letter codes, e.g. en, es, fr. The first is used for automatic downloads."
        />
        <CheckboxField name="autoDownload" defaultChecked={data?.autoDownload ?? false}>
          Automatically download subtitles in the first language when something is added to the library (uses your daily
          OpenSubtitles quota).
        </CheckboxField>

        {saved && (
          <p role="status" className="text-sm text-emerald-300">
            Saved.
          </p>
        )}
        {(error ?? save.error) && <FormAlert>{error ?? save.error!.message}</FormAlert>}
        <div className="flex justify-between gap-2">
          <div>
            {configured && (
              <Button
                type="button"
                variant="danger"
                disabled={remove.isPending}
                onClick={() => window.confirm("Disconnect OpenSubtitles? Downloaded subtitles stay.") && remove.mutate()}
              >
                Disconnect
              </Button>
            )}
          </div>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Checking…" : "Save"}
          </Button>
        </div>
      </form>
    </section>
  );
}
