import { CheckCircle2 } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button, FormAlert, TextField } from "../ui";
import { useMetadataSettings, useRemoveTmdbKey, useSaveTmdbKey } from "../../hooks/useLibrary";

/** The TMDB key form (Settings → Metadata and first run). `actions` go to the left of the save button. */
export function TmdbKeyForm({ actions, onSaved }: { actions?: ReactNode; onSaved?: () => void }) {
  const { data } = useMetadataSettings();
  const save = useSaveTmdbKey();
  const remove = useRemoveTmdbKey();
  const [message, setMessage] = useState<string | null>(null);
  const configured = data?.tmdb.configured ?? false;

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const key = String(new FormData(form).get("tmdbApiKey") ?? "").trim();
    if (!key) return;
    setMessage(null);
    save.mutate(key, {
      onSuccess: ({ queued }) => {
        form.reset();
        setMessage(queued ? `Key saved. Looking up ${queued} title${queued === 1 ? "" : "s"} in the background.` : "Key saved.");
        onSaved?.();
      },
    });
  }

  return (
      <form onSubmit={onSubmit} noValidate className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <p className="flex items-center gap-2 text-sm">
          {configured ? (
            <>
              <CheckCircle2 className="size-4 text-emerald-400" aria-hidden="true" />
              <span className="text-zinc-300">TMDB key saved. Enter a new one to replace it.</span>
            </>
          ) : (
            <span className="text-zinc-400">No TMDB key yet: movies and TV show placeholder posters.</span>
          )}
        </p>
        <TextField
          label="TMDB API key or read access token"
          name="tmdbApiKey"
          type="password"
          autoComplete="off"
          placeholder={configured ? "Saved" : ""}
          hint="Tested before saving. Stored encrypted and never shown again."
        />
        {message && (
          <p role="status" className="text-sm text-emerald-300">
            {message}
          </p>
        )}
        {save.error && <FormAlert>{save.error.message}</FormAlert>}
        <div className="flex justify-between gap-2">
          <div className="flex gap-2">
            {actions}
            {configured && (
              <Button
                type="button"
                variant="danger"
                disabled={remove.isPending}
                onClick={() => {
                  if (window.confirm("Remove the TMDB key? Existing posters and details stay.")) {
                    remove.mutate(undefined, { onSuccess: () => setMessage(null) });
                  }
                }}
              >
                Remove key
              </Button>
            )}
          </div>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Checking…" : "Save"}
          </Button>
        </div>
      </form>
  );
}

export function MetadataSettings() {
  return (
    <section aria-labelledby="metadata-heading" className="space-y-4">
      <div>
        <h2 id="metadata-heading" className="text-lg font-semibold">
          Metadata
        </h2>
        <p className="text-sm text-zinc-400">
          Posters, descriptions, ratings, cast and episode names. Anime comes from AniList and needs no setup. Movies and TV
          come from TMDB, which needs a free API key: sign up at themoviedb.org, then Settings → API.
        </p>
      </div>

      <TmdbKeyForm />
    </section>
  );
}
