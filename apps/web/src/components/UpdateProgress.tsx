import { ArrowUpCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { setUpdatingTo, useUpdateStatus, useUpdatingTo } from "../hooks/useUpdates";

/** How long to wait for HiveLive to come back on the new version before saying where to look. */
const GIVE_UP_MS = 5 * 60_000;

/**
 * Admins, in the tab that started an update (addendum 4): how it's going, on every page. Once HiveLive answers
 * on the new version, the page reloads (for the new web app too).
 */
export function UpdateProgress({ isAdmin }: { isAdmin: boolean }) {
  const updating = useUpdatingTo();
  const { data, dataUpdatedAt, errorUpdatedAt } = useUpdateStatus(isAdmin);
  // Re-render now and then, so "taking too long" shows even when nothing answers.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!updating) return;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [updating]);

  const arrived = Boolean(updating && data?.current === updating.version);
  useEffect(() => {
    if (!arrived) return;
    setUpdatingTo(null);
    window.location.reload();
  }, [arrived]);

  if (!isAdmin || !updating || arrived) return null;
  const { version, since } = updating;
  const fresh = dataUpdatedAt > since;
  // HiveLive stopped answering at some point (restarting), and answers again.
  const wentDown = errorUpdatedAt > since;
  const back = wentDown && dataUpdatedAt > errorUpdatedAt;
  const install = data?.install;

  let message: string;
  let done = false;
  if (fresh && install?.state === "failed" && install.version === version) {
    message = install.error ?? `Couldn't install HiveLive ${version}.`;
    done = true;
  } else if (back && install?.state === "idle") {
    message = `HiveLive restarted on ${data?.current}, not ${version}: the update didn't take. Its log is logs/update.log in HiveLive's data folder.`;
    done = true;
  } else if (now - since > GIVE_UP_MS) {
    message = `HiveLive ${version} hasn't answered yet. If it doesn't, look at logs/update.log in HiveLive's data folder.`;
    done = true;
  } else if (!wentDown && install?.state === "downloading") {
    const pct = install.progress === null ? null : Math.round(install.progress * 100);
    message = `Downloading HiveLive ${version}${pct === null ? "…" : ` (${pct}%)`}`;
  } else {
    message = `Installing HiveLive ${version}. It restarts, and this page reloads when it's back.`;
  }

  return (
    <div className="fixed inset-x-4 bottom-20 z-50 flex items-center gap-3 rounded-xl border border-amber-400/30 bg-zinc-900 p-3 text-sm text-amber-100 shadow-lg md:inset-x-auto md:right-6 md:bottom-6 md:max-w-md">
      <ArrowUpCircle className={`size-5 shrink-0 text-amber-300 ${done ? "" : "animate-pulse"}`} aria-hidden="true" />
      <p role="status" className="min-w-0 flex-1">
        {message}
      </p>
      {done && (
        <button
          type="button"
          aria-label="Dismiss the update message"
          className="grid size-8 shrink-0 place-items-center rounded-lg text-amber-200 hover:bg-amber-400/10"
          onClick={() => setUpdatingTo(null)}
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
