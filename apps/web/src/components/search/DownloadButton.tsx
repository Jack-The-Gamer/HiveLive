import { Check, Download, LoaderCircle } from "lucide-react";
import { Link } from "react-router";
import type { SearchResult } from "@hivelive/shared";
import { useAddDownload } from "../../hooks/useDownloads";

/** Sends a result to the download client. Shows "In Downloads" once it's there. */
export function DownloadButton({ result, inDownloads }: { result: SearchResult; inDownloads: boolean }) {
  const add = useAddDownload();

  if (inDownloads || add.isSuccess) {
    return (
      <Link
        to="/downloads"
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-emerald-300 hover:bg-zinc-800"
        title="Open Downloads"
      >
        <Check className="size-3.5" aria-hidden="true" /> In Downloads
      </Link>
    );
  }

  return (
    <div className="flex flex-col items-end">
      <button
        type="button"
        onClick={() => add.mutate(result.id)}
        disabled={add.isPending}
        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400/10 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-amber-300 hover:bg-amber-400/20 disabled:opacity-60"
        aria-label={`Download ${result.title}`}
      >
        {add.isPending ? (
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Download className="size-3.5" aria-hidden="true" />
        )}
        Download
      </button>
      {add.error && (
        <p role="alert" className="mt-1 max-w-56 text-right text-xs text-red-400">
          {add.error.message}
        </p>
      )}
    </div>
  );
}
