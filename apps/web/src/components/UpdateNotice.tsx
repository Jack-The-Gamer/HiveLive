import { ArrowUpCircle, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { useUpdateStatus } from "../hooks/useUpdates";

const DISMISSED = "hl:update-dismissed";

/** Admins only: "HiveLive X is available", until dismissed for that version (addendum 2, phase D). */
export function UpdateNotice({ isAdmin }: { isAdmin: boolean }) {
  const { data } = useUpdateStatus(isAdmin);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED));
  if (!isAdmin || !data?.newer || !data.latest || dismissed === data.latest.version) return null;
  const { version, url } = data.latest;

  return (
    <aside aria-label="Update available" className="mb-6 flex items-center gap-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
      <ArrowUpCircle className="size-5 shrink-0 text-amber-300" aria-hidden="true" />
      <p className="min-w-0 flex-1">
        HiveLive {version} is available (you have {data.current}).{" "}
        <a href={url} target="_blank" rel="noreferrer" className="font-medium underline hover:text-amber-50">
          What's new and downloads
        </a>
        <span className="text-amber-200/70"> · </span>
        <Link to="/settings#updates-heading" className="underline hover:text-amber-50">
          {data.install.canInstall ? "Update now" : "How to update"}
        </Link>
      </p>
      <button
        type="button"
        aria-label={`Dismiss the notice about HiveLive ${version}`}
        className="grid size-8 shrink-0 place-items-center rounded-lg text-amber-200 hover:bg-amber-400/10"
        onClick={() => {
          localStorage.setItem(DISMISSED, version);
          setDismissed(version);
        }}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </aside>
  );
}
