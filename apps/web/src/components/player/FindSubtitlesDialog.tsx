import { BadgeCheck, Download, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LANGUAGES, languageName, type SubtitleTrackView } from "@hivelive/shared";
import { useDownloadSubtitle, useSubtitleSearch } from "../../hooks/useSubtitles";
import { Badge, Button, FormAlert } from "../ui";

const COMMON = ["en", "es", "fr", "de", "it", "pt", "nl", "sv", "pl", "ru", "ja", "ko", "zh", "ar", "tr"];

/** Search OpenSubtitles for the playing file and pick one. Exact-file (hash) matches are listed first. */
export function FindSubtitlesDialog({
  fileId,
  open,
  preferredLanguages,
  onClose,
  onPicked,
}: {
  fileId: string;
  open: boolean;
  preferredLanguages: string[];
  onClose: () => void;
  onPicked: (track: SubtitleTrackView) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [language, setLanguage] = useState(preferredLanguages[0] ?? "en");
  const search = useSubtitleSearch(fileId, language, open);
  const download = useDownloadSubtitle(fileId);
  const options = [...new Set([...preferredLanguages, ...COMMON])].filter((l) => LANGUAGES[l]);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="find-subs-title"
      className="m-auto w-[min(40rem,calc(100vw-2rem))] rounded-2xl border border-zinc-800 bg-zinc-950 p-0 text-zinc-100 shadow-2xl backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between gap-3 border-b border-zinc-800 p-4">
        <h2 id="find-subs-title" className="font-semibold">
          Find subtitles
        </h2>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-zinc-400">
            Language
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-200"
            >
              {options.map((l) => (
                <option key={l} value={l}>
                  {languageName(l)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
      </div>

      <div className="space-y-3 p-4">
        {search.isFetching && <p className="text-sm text-zinc-500">Searching OpenSubtitles…</p>}
        {search.error && <FormAlert>{search.error.message}</FormAlert>}
        {download.error && <FormAlert>{download.error.message}</FormAlert>}
        {search.data?.length === 0 && <p className="text-sm text-zinc-400">No {languageName(language)} subtitles found for this title.</p>}

        <ul className="max-h-[55vh] space-y-2 overflow-y-auto">
          {search.data?.map((r) => (
            <li key={r.fileId} className="flex items-center gap-3 rounded-xl border border-zinc-800 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={r.release}>
                  {r.release}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                  {r.hashMatch && (
                    <Badge tone="green">
                      <BadgeCheck className="mr-1 size-3" aria-hidden="true" /> Matches this file
                    </Badge>
                  )}
                  {r.hearingImpaired && <Badge>SDH</Badge>}
                  {r.machineTranslated && <span className="text-amber-300/80">Machine translated</span>}
                  <span>{r.downloadCount.toLocaleString()} downloads</span>
                </div>
              </div>
              <Button
                variant={r.hashMatch ? "primary" : "secondary"}
                className="shrink-0 px-3 py-1.5"
                disabled={download.isPending}
                onClick={() => download.mutate(r, { onSuccess: (track) => onPicked(track) })}
              >
                <Download className="size-4" aria-hidden="true" /> Use
              </Button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-zinc-500">
          "Matches this file" means OpenSubtitles recognised this exact release, so timing should be right. Others may
          need the offset adjusted.
        </p>
      </div>
    </dialog>
  );
}
