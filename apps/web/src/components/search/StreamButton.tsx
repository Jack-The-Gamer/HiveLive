import { LoaderCircle, Play } from "lucide-react";
import { useNavigate } from "react-router";
import type { SearchResult } from "@hivelive/shared";
import { useStartPreview } from "../../hooks/usePreview";

/** Starts watching a result while it downloads (shown only when an admin turned previews on). */
export function StreamButton({ result }: { result: SearchResult }) {
  const start = useStartPreview();
  const navigate = useNavigate();

  return (
    <div className="flex flex-col items-end">
      <button
        type="button"
        onClick={() => start.mutate(result.id, { onSuccess: (view) => navigate(`/preview/${view.id}`) })}
        disabled={start.isPending}
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-zinc-200 hover:bg-zinc-800 disabled:opacity-60"
        aria-label={`Stream ${result.title} now`}
        title="Watch now, while it downloads"
      >
        {start.isPending ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
        Stream
      </button>
      {start.error && (
        <p role="alert" className="mt-1 max-w-56 text-right text-xs text-red-400">
          {start.error.message}
        </p>
      )}
    </div>
  );
}
