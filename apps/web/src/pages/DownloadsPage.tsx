import { Pause, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { DownloadStatus, DownloadView } from "@hivelive/shared";
import { Button, FormAlert } from "../components/ui";
import { useCurrentUser } from "../hooks/useAuth";
import {
  useDownloadClientStatus,
  useDownloads,
  useOrganizeDownload,
  usePauseDownload,
  useRemoveDownload,
  useResumeDownload,
} from "../hooks/useDownloads";
import { formatAge, formatBytes, formatEta, formatSpeed } from "../lib/format";
import { useRealtimeConnected } from "../lib/realtime";
import { usePageTitle } from "../hooks/usePageTitle";

const STATUS: Record<DownloadStatus, { label: string; className: string; bar: string }> = {
  QUEUED: { label: "Queued", className: "bg-zinc-800 text-zinc-300", bar: "bg-zinc-500" },
  DOWNLOADING: { label: "Downloading", className: "bg-amber-400/15 text-amber-300", bar: "bg-amber-400" },
  PAUSED: { label: "Paused", className: "bg-zinc-800 text-zinc-400", bar: "bg-zinc-500" },
  SEEDING: { label: "Downloaded", className: "bg-emerald-500/15 text-emerald-300", bar: "bg-emerald-500" },
  ORGANIZING: { label: "Organizing", className: "bg-sky-500/15 text-sky-300", bar: "bg-sky-500" },
  COMPLETE: { label: "In library", className: "bg-emerald-500/15 text-emerald-300", bar: "bg-emerald-500" },
  FAILED: { label: "Failed", className: "bg-red-500/15 text-red-300", bar: "bg-red-500" },
};

function addedWhen(iso: string): string {
  const age = formatAge(iso);
  return age === "today" ? "today" : `${age} ago`;
}

function DownloadRow({ d, canManage }: { d: DownloadView; canManage: boolean }) {
  const pause = usePauseDownload();
  const resume = useResumeDownload();
  const remove = useRemoveDownload();
  const organize = useOrganizeDownload();
  const [confirming, setConfirming] = useState(false);
  const status = STATUS[d.status];
  const pct = Math.round(d.progress * 1000) / 10;
  const error = pause.error ?? resume.error ?? remove.error ?? organize.error;
  // A finished download whose organizing failed (e.g. missing path mapping) can be retried.
  const canRetryOrganize = canManage && d.status === "FAILED" && d.progress >= 1;

  return (
    <li className="space-y-2.5 py-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium break-words">{d.title}</p>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-500">
            <span className={`rounded px-1.5 py-0.5 font-semibold ${status.className}`}>{status.label}</span>
            {d.sizeBytes && <span className="tabular-nums">{formatBytes(d.sizeBytes)}</span>}
            {d.status === "DOWNLOADING" && (
              <>
                <span className="tabular-nums text-zinc-300">{formatSpeed(d.downloadSpeed)}</span>
                <span className="tabular-nums">{formatEta(d.eta)} left</span>
              </>
            )}
            <span>
              added {addedWhen(d.createdAt)} by {d.addedBy}
            </span>
          </p>
        </div>

        {/* Only the person who added it, or an admin, can change it (the API checks too). */}
        {canManage && (
        <div className="flex shrink-0 items-center gap-1">
          {(d.status === "DOWNLOADING" || d.status === "QUEUED") && (
            <button
              type="button"
              onClick={() => pause.mutate(d.id)}
              disabled={pause.isPending}
              className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
              aria-label={`Pause ${d.title}`}
              title="Pause"
            >
              <Pause className="size-4" />
            </button>
          )}
          {d.status === "PAUSED" && (
            <button
              type="button"
              onClick={() => resume.mutate(d.id)}
              disabled={resume.isPending}
              className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
              aria-label={`Resume ${d.title}`}
              title="Resume"
            >
              <Play className="size-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfirming((c) => !c)}
            className="rounded-lg p-2 text-zinc-400 hover:bg-red-500/10 hover:text-red-300"
            aria-label={`Remove ${d.title}`}
            aria-expanded={confirming}
            title="Remove"
          >
            <Trash2 className="size-4" />
          </button>
        </div>
        )}
      </div>

      <div
        className="h-1.5 overflow-hidden rounded-full bg-zinc-800"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${d.title} progress`}
      >
        <div className={`h-full rounded-full transition-[width] duration-700 ${status.bar}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="text-right text-xs text-zinc-500 tabular-nums">{pct}%</p>

      {d.errorMessage && (
        <p className={`text-sm ${d.status === "FAILED" ? "text-red-400" : "text-zinc-500"}`}>{d.errorMessage}</p>
      )}
      {(d.libraryItemId || canRetryOrganize) && (
        <div className="flex flex-wrap gap-2">
          {d.status === "COMPLETE" && d.libraryItemId && (
            <Link
              to={`/library/${d.libraryItemId}`}
              className="text-sm font-medium text-amber-300 hover:underline"
            >
              Open in library →
            </Link>
          )}
          {canRetryOrganize && (
            <Button variant="secondary" className="px-3 py-1.5" disabled={organize.isPending} onClick={() => organize.mutate(d.id)}>
              Retry organizing
            </Button>
          )}
        </div>
      )}
      {error && <FormAlert>{error.message}</FormAlert>}

      {canManage && confirming && (
        <div className="flex flex-wrap items-center justify-end gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-sm">
          <span className="mr-auto text-zinc-400">Remove from HiveLive and the download client?</span>
          <Button variant="ghost" className="px-3 py-1.5" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            className="px-3 py-1.5"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ id: d.id, deleteFiles: false })}
          >
            Remove, keep files
          </Button>
          <Button
            variant="danger"
            className="border border-red-500/40 px-3 py-1.5"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ id: d.id, deleteFiles: true })}
          >
            Remove and delete files
          </Button>
        </div>
      )}
    </li>
  );
}

export function DownloadsPage() {
  usePageTitle("Downloads");
  const { data: downloads, isPending, error } = useDownloads();
  const { data: clientStatus } = useDownloadClientStatus();
  const { data: user } = useCurrentUser();
  const live = useRealtimeConnected();

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Downloads</h1>
        <span
          className="inline-flex items-center gap-1.5 text-xs text-zinc-500"
          title={live ? "Updates arrive as they happen" : "Reconnecting to live updates…"}
        >
          <span className={`size-1.5 rounded-full ${live ? "bg-emerald-500" : "bg-zinc-600"}`} aria-hidden="true" />
          {live ? "Live" : "Reconnecting…"}
        </span>
      </div>

      {clientStatus && !clientStatus.configured && (
        <FormAlert>
          No download client is connected.{" "}
          {user?.role === "ADMIN" ? (
            <Link to="/settings" className="font-medium underline">
              Connect a download client in Settings
            </Link>
          ) : (
            "Ask your admin to connect a download client."
          )}
        </FormAlert>
      )}
      {clientStatus?.paused && (
        <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-200">
          {clientStatus.paused.reason} They carry on when it's back.{" "}
          {user?.role === "ADMIN" && (
            <Link to="/settings" className="font-medium underline">
              Network settings
            </Link>
          )}
        </div>
      )}
      {error && <FormAlert>{error.message}</FormAlert>}
      {isPending && <p className="text-sm text-zinc-500">Loading…</p>}

      {downloads?.length === 0 && (
        <div className="rounded-xl border border-dashed border-zinc-800 p-8 text-center text-zinc-400">
          Nothing downloading.{" "}
          <Link to="/search" className="font-medium text-amber-300 hover:underline">
            Find something in Search
          </Link>
        </div>
      )}

      {downloads && downloads.length > 0 && (
        <ul className="divide-y divide-zinc-800" aria-live="polite">
          {downloads.map((d) => (
            <DownloadRow key={d.id} d={d} canManage={user?.role === "ADMIN" || user?.username === d.addedBy} />
          ))}
        </ul>
      )}
    </div>
  );
}
