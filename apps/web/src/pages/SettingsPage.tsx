import { AccountSettings } from "../components/settings/AccountSettings";
import { PeopleSettings } from "../components/settings/PeopleSettings";
import { DownloadClientSettings } from "../components/settings/DownloadClientSettings";
import { LibraryFolderSettings } from "../components/settings/LibraryFolderSettings";
import { TorrentNetworkSettings } from "../components/settings/TorrentNetworkSettings";
import { IndexerSettings } from "../components/settings/IndexerSettings";
import { P2pIndexSettings } from "../components/settings/P2pIndexSettings";
import { MetadataSettings } from "../components/settings/MetadataSettings";
import { NotificationSettings } from "../components/settings/NotificationSettings";
import { PluginSettings } from "../components/settings/PluginSettings";
import { PlaybackSettings } from "../components/settings/PlaybackSettings";
import { StreamingSettings } from "../components/settings/StreamingSettings";
import { SubtitleSettings } from "../components/settings/SubtitleSettings";
import { UpdateSettings } from "../components/settings/UpdateSettings";
import { useEffect } from "react";
import { useLocation } from "react-router";
import { useCurrentUser } from "../hooks/useAuth";
import { usePageTitle } from "../hooks/usePageTitle";

export function SettingsPage() {
  usePageTitle("Settings");
  const { data: user } = useCurrentUser();
  const { hash } = useLocation();
  // Links like /settings#notifications land on that section.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash, user]);

  return (
    <div className="max-w-3xl space-y-10">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Settings</h1>
      {/* Personal settings, for everyone. */}
      <NotificationSettings isAdmin={user?.role === "ADMIN"} />
      {user && <AccountSettings totpEnabled={user.totpEnabled} />}
      {user?.role === "ADMIN" ? (
        <>
          <PeopleSettings selfId={user.id} />
          <LibraryFolderSettings />
          <IndexerSettings />
          <P2pIndexSettings />
          <DownloadClientSettings />
          <TorrentNetworkSettings />
          <MetadataSettings />
          <SubtitleSettings />
          <PlaybackSettings />
          <StreamingSettings />
          <PluginSettings />
          <UpdateSettings />
        </>
      ) : (
        <p className="text-sm text-zinc-400">Only admins can change server settings.</p>
      )}
    </div>
  );
}
