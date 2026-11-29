import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button, FormAlert, TextField } from "../ui";
import { FolderPicker } from "./FolderPicker";
import { useFolderCheck, useLibraryFolder, useSaveLibraryFolder } from "../../hooks/useLibraryFolder";
import { ApiError } from "../../lib/api";

/** Waits until typing stops before asking the server about a path. */
function useDebounced(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/**
 * The library folder (first run and Settings): pick a folder, see whether downloads are on the same drive (so
 * finished files are linked, not copied), and save. `actions` go to the left of the save button.
 */
export function LibraryFolderForm({ submitLabel, onSaved, actions }: { submitLabel: string; onSaved?: () => void; actions?: ReactNode }) {
  const { data, isPending, error: loadError } = useLibraryFolder();
  const save = useSaveLibraryFolder();
  const [path, setPath] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const value = path ?? data?.mediaRoot ?? "";
  const settled = useDebounced(value.trim(), 350);
  const check = useFolderCheck(settled);
  const result = check.data && check.data.path && settled ? check.data : null;
  const moveDownloads = result?.sameDriveAsDownloads === false;
  const downloadsValue = downloads ?? result?.suggestedDownloadsPath ?? "";

  if (isPending) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (loadError || !data) return <FormAlert>{loadError?.message ?? "Couldn't load the library folder."}</FormAlert>;

  const apiError = save.error instanceof ApiError ? save.error : null;
  const fieldError = apiError?.fields?.mediaRoot ?? (settled === value.trim() ? (result?.problem ?? undefined) : undefined);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    if (data!.lockedBy) return onSaved?.();
    save.mutate(
      { mediaRoot: value.trim(), downloadsPath: moveDownloads && downloadsValue.trim() ? downloadsValue.trim() : undefined },
      {
        onSuccess: () => {
          setPath(null);
          setDownloads(null);
          setSaved(true);
          onSaved?.();
        },
      },
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      {data.lockedBy ? (
        <p className="text-sm wrap-anywhere text-zinc-300">
          The library folder is <span className="font-mono">{data.mediaRoot}</span>, set by {data.lockedBy}. To change it,
          change {data.lockedBy} (in Docker, mount another folder there) and restart HiveLive.
        </p>
      ) : (
        <>
          <FolderPicker
            label="Library folder"
            value={value}
            onChange={(p) => {
              setPath(p);
              setSaved(false);
            }}
            hint="Where HiveLive keeps organized movies, shows and anime. Created if it doesn't exist."
            error={fieldError}
          />
          {result && !result.problem && (
            <p role="status" className="text-sm wrap-anywhere text-zinc-400">
              {result.sameDriveAsDownloads === true &&
                `Downloads stay in ${data.downloadsPath}, on the same drive, so finished files are linked rather than copied.`}
              {moveDownloads && "Downloads are on another drive, so finished files would be copied. Downloads will go here instead:"}
              {result.sameDriveAsDownloads === null && "Your download client chooses where downloads go: keep them on the same drive as this folder."}
            </p>
          )}
          {moveDownloads && (
            <TextField
              label="Downloads folder"
              value={downloadsValue}
              onChange={(e) => setDownloads(e.target.value)}
              hint="On the library's drive, so finished files are linked (no extra space). Change it later in Settings → Download client."
              error={apiError?.fields?.downloadsPath}
              spellCheck={false}
            />
          )}
          {data.previous.length > 0 && (
            <p className="text-xs wrap-anywhere text-zinc-500">
              Files already organized in {data.previous.join(", ")} stay there and keep playing. Only new ones go to the folder above.
            </p>
          )}
        </>
      )}

      {saved && !onSaved && (
        <p role="status" className="text-sm text-emerald-300">
          Saved.
        </p>
      )}
      {save.error && !apiError?.fields && <FormAlert>{save.error.message}</FormAlert>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">{actions}</div>
        <Button type="submit" disabled={save.isPending || Boolean(fieldError)}>
          {save.isPending ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
