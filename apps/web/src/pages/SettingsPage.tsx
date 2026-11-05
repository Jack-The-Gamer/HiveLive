import { DownloadClientSettings } from "../components/settings/DownloadClientSettings";
import { IndexerSettings } from "../components/settings/IndexerSettings";
import { useCurrentUser } from "../hooks/useAuth";

export function SettingsPage() {
  const { data: user } = useCurrentUser();

  return (
    <div className="max-w-3xl space-y-10">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Settings</h1>
      {user?.role === "ADMIN" ? (
        <>
          <IndexerSettings />
          <DownloadClientSettings />
        </>
      ) : (
        <p className="text-zinc-400">Only admins can change server settings.</p>
      )}
    </div>
  );
}
