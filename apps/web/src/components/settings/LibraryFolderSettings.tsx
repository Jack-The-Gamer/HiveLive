import { LibraryFolderForm } from "./LibraryFolderForm";

/** Settings → Library folder: the same choice as first run. */
export function LibraryFolderSettings() {
  return (
    <section aria-labelledby="library-folder-heading" className="space-y-4">
      <div>
        <h2 id="library-folder-heading" className="text-lg font-semibold">
          Library folder
        </h2>
        <p className="text-sm text-zinc-400">
          Finished downloads are organized here (Movies, TV, Anime). Changing it doesn't move anything: new files go to the
          new folder, and files already in the library keep playing from where they are.
        </p>
      </div>
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <LibraryFolderForm submitLabel="Save" />
      </div>
    </section>
  );
}
