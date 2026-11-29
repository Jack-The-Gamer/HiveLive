import { ArrowUp, Folder, FolderPlus, HardDrive } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button, FormAlert, TextField } from "../ui";
import { useCreateFolder, useFolderListing } from "../../hooks/useLibraryFolder";
import { ApiError } from "../../lib/api";

/** The folder a path is in ("D:\Media" → "D:\", "/srv/media" → "/srv"), or null at a drive's root. */
export function parentOf(path: string): string | null {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (cut < 0) return null;
  const parent = trimmed.slice(0, cut);
  if (/^[a-zA-Z]:$/.test(parent)) return `${parent}\\`;
  return parent || "/";
}

/**
 * A folder on the server, typed or picked by browsing its folders (admin-only API). Not a <form>: it sits inside
 * the form that saves the choice.
 */
export function FolderPicker({
  label,
  value,
  onChange,
  hint,
  error,
}: {
  label: string;
  value: string;
  onChange: (path: string) => void;
  hint?: ReactNode;
  error?: string;
}) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const listing = useFolderListing(browsing);
  const roots = useFolderListing(null).data?.roots ?? [];
  const create = useCreateFolder();
  const shown = listing.data && listing.data.path === browsing ? listing.data : null;

  function openBrowser() {
    // Start where the chosen folder is, so it's one click to go in or pick a sibling.
    setBrowsing(value.trim() ? parentOf(value.trim()) : null);
    setOpen(true);
  }

  function createFolder() {
    const name = newName.trim();
    if (!browsing || !name) return;
    create.mutate(
      { parent: browsing, name },
      {
        onSuccess: ({ path }) => {
          setNewName("");
          setBrowsing(path);
          onChange(path);
        },
      },
    );
  }

  const createError = create.error instanceof ApiError ? (create.error.fields?.name ?? create.error.message) : create.error?.message;

  return (
    <div className="space-y-3">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <TextField label={label} value={value} onChange={(e) => onChange(e.target.value)} hint={hint} error={error} spellCheck={false} />
        </div>
        <Button
          type="button"
          variant="secondary"
          className={hint || error ? "mb-6" : ""}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => (open ? setOpen(false) : openBrowser())}
        >
          {open ? "Close" : "Browse…"}
        </Button>
      </div>

      {open && (
        <div id={panelId} className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
          <nav aria-label="Drives and starting points" className="flex flex-wrap gap-1.5">
            {roots.map((r) => (
              <Button
                key={r.path}
                type="button"
                variant="ghost"
                className="px-2.5 py-1.5 text-xs"
                aria-current={browsing === r.path ? "location" : undefined}
                onClick={() => setBrowsing(r.path)}
              >
                <HardDrive className="size-3.5" aria-hidden="true" />
                {r.name}
              </Button>
            ))}
          </nav>

          {browsing && (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                className="px-2 py-1.5"
                aria-label="Up one folder"
                onClick={() => setBrowsing(shown?.parent ?? parentOf(browsing))}
              >
                <ArrowUp className="size-4" aria-hidden="true" />
              </Button>
              <p className="min-w-0 flex-1 truncate font-mono text-sm text-zinc-300" title={browsing}>
                {browsing}
              </p>
              <Button type="button" className="px-3 py-1.5 text-xs" onClick={() => onChange(browsing)}>
                Use this folder
              </Button>
            </div>
          )}

          {listing.error && browsing && <FormAlert>{listing.error.message}</FormAlert>}
          {!browsing && <p className="text-sm text-zinc-500">Choose a drive or starting point above.</p>}
          {browsing && listing.isPending && <p className="text-sm text-zinc-500">Loading…</p>}

          {shown && (
            <>
              {shown.folders.length === 0 ? (
                <p className="text-sm text-zinc-500">No folders here.</p>
              ) : (
                <ul aria-label={`Folders in ${shown.path}`} className="max-h-64 space-y-0.5 overflow-y-auto">
                  {shown.folders.map((f) => (
                    <li key={f.path}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-zinc-200 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-amber-400"
                        onClick={() => setBrowsing(f.path)}
                      >
                        <Folder className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
                        <span className="truncate">{f.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {shown.truncated && <p className="text-xs text-zinc-500">Only the first 500 folders are shown. Type the path above instead.</p>}

              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <TextField
                    label="New folder here"
                    value={newName}
                    placeholder="Media"
                    error={createError}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => {
                      // Not the surrounding form's submit.
                      if (e.key === "Enter") {
                        e.preventDefault();
                        createFolder();
                      }
                    }}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  className={createError ? "mb-6" : ""}
                  disabled={!newName.trim() || create.isPending}
                  onClick={createFolder}
                >
                  <FolderPlus className="size-4" aria-hidden="true" />
                  Create
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
