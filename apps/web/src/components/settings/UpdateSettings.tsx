import { ArrowUpCircle, RefreshCw } from "lucide-react";
import type { UpdateStatusView } from "@hivelive/shared";
import { useCheckForUpdates, useInstallUpdate, useSaveUpdateSettings, useUpdateStatus } from "../../hooks/useUpdates";
import { Button, FormAlert, Switch } from "../ui";

/** Admin: this version, the latest release, whether to check (addendum 2, phase D), and installing it (addendum 4). */
export function UpdateSettings() {
  const { data, error } = useUpdateStatus(true);
  const check = useCheckForUpdates();
  const save = useSaveUpdateSettings();
  const install = useInstallUpdate();

  return (
    <section aria-labelledby="updates-heading" className="space-y-4">
      <div>
        <h2 id="updates-heading" className="text-lg font-semibold">
          Updates
        </h2>
        <p className="text-sm text-zinc-400">
          HiveLive can tell admins when a new version is out, and on some installs install it. It asks GitHub for the latest
          release at most once a day, while an admin is using HiveLive, and sends nothing about this server.
        </p>
      </div>

      <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="font-medium">HiveLive {data?.current ?? "…"}</p>
            <p role="status" className="text-sm text-zinc-400">
              {!data
                ? "Loading…"
                : !data.enabled
                  ? "Not checking for updates."
                  : data.error
                    ? data.error
                    : data.newer && data.latest
                      ? `Version ${data.latest.version} is available.`
                      : data.latest
                        ? "Up to date."
                        : "No releases published yet."}
            </p>
            {data?.newer && data.latest && (
              <a href={data.latest.url} target="_blank" rel="noreferrer" className="text-sm font-medium text-amber-300 underline hover:text-amber-200">
                What's new and downloads
              </a>
            )}
          </div>
          {data?.enabled && (
            <Button type="button" variant="secondary" className="px-3 py-1.5" disabled={check.isPending} onClick={() => check.mutate()}>
              <RefreshCw className={`size-4 ${check.isPending ? "animate-spin" : ""}`} aria-hidden="true" /> Check now
            </Button>
          )}
        </div>

        {data?.newer && data.latest && <InstallUpdate status={data} version={data.latest.version} install={install} />}

        <div className="flex items-center justify-between gap-4 border-t border-zinc-800 pt-4">
          <div>
            <p className="font-medium">Check for updates</p>
            <p className="text-sm text-zinc-400">
              {data?.disabledByServer ? "Turned off on the server (UPDATE_CHECK=false)." : data?.enabled ? "On" : "Off"}
            </p>
          </div>
          <Switch
            checked={data?.enabled ?? false}
            onChange={(on) => save.mutate(on)}
            disabled={!data || data.disabledByServer || save.isPending}
            label="Check for updates"
          />
        </div>
        {(error || check.error || save.error) && <FormAlert>{(error ?? check.error ?? save.error)!.message}</FormAlert>}
      </div>
    </section>
  );
}

/** Update and restart, its progress, or how to update when this install can't do it itself. */
function InstallUpdate({ status, version, install }: { status: UpdateStatusView; version: string; install: ReturnType<typeof useInstallUpdate> }) {
  const { canInstall, manual, state, progress, error } = status.install;
  if (!canInstall) {
    return (
      <div className="border-t border-zinc-800 pt-4">
        <p className="font-medium">How to update</p>
        <p className="text-sm break-words text-zinc-400">{manual}</p>
      </div>
    );
  }
  const running = state === "downloading" || state === "installing";
  const pct = progress === null ? null : Math.round(progress * 100);
  return (
    <div className="space-y-3 border-t border-zinc-800 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="font-medium">Install {version}</p>
          <p className="text-sm text-zinc-400">
            {state === "downloading"
              ? `Downloading${pct === null ? "…" : ` (${pct}%)`}`
              : state === "installing"
                ? "Installing. HiveLive restarts in a moment."
                : "HiveLive downloads it, checks its signature, and restarts. Playback and downloads pause for a minute or two."}
          </p>
        </div>
        <Button type="button" className="px-3 py-1.5" disabled={running || install.isPending} onClick={() => install.mutate(version)}>
          <ArrowUpCircle className="size-4" aria-hidden="true" /> Update and restart
        </Button>
      </div>
      {state === "downloading" && (
        <div
          className="h-1.5 overflow-hidden rounded-full bg-zinc-800"
          role="progressbar"
          aria-valuenow={pct ?? undefined}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Downloading HiveLive ${version}`}
        >
          <div className="h-full rounded-full bg-amber-400 transition-[width] duration-700" style={{ width: `${pct ?? 0}%` }} />
        </div>
      )}
      {state === "failed" && error && <FormAlert>{error}</FormAlert>}
      {install.error && <FormAlert>{install.error.message}</FormAlert>}
    </div>
  );
}
