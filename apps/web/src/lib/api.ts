import {
  API_PREFIX,
  capsToQuery,
  type BrowserCaps,
  type CreateFolderInput,
  type FolderCheck,
  type FolderListing,
  type LibraryFolderInput,
  type LibraryFolderView,
  type TorrentNetworkInput,
  type TorrentNetworkView,
  type TorrentPauseNotice,
  type StreamSessionView,
  type ApiErrorBody,
  type AuthStatus,
  type DiscoverResponse,
  type RecommendedResponse,
  type DownloadClientInput,
  type DownloadClientSettingsView,
  type PluginInstallResult,
  type UpdateStatusView,
  type DownloadClientTestResult,
  type DownloadClientView,
  type DownloadView,
  type IndexerInput,
  type IndexerTestResult,
  type IndexerUpdate,
  type IndexerView,
  type LibraryItemDetail,
  type LibraryItemSummary,
  type AccountSummary,
  type CreateUserRequest,
  type DisableTotpRequest,
  type LoginRequest,
  type LoginResult,
  type MetadataCandidate,
  type MetadataProvider,
  type MetadataSettingsView,
  type PlaybackInfo,
  type PlaybackSettingsView,
  type P2pIndexSettingsView,
  type P2pSettingsUpdate,
  type ContinueWatchingEntry,
  type FollowedShowView,
  type NotificationPluginView,
  type PluginView,
  type NotificationSettingsView,
  type NotificationsResponse,
  type WebhookInput,
  type ProgressInput,
  type PreviewSettingsView,
  type PreviewSupport,
  type PreviewView,
  type PublicUser,
  type SearchResponse,
  type SetupRequest,
  type SubtitleSearchResult,
  type SubtitleSettingsInput,
  type SubtitleSettingsView,
  type SubtitleTrackView,
} from "@hivelive/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

/** JSON in and out; a Blob body (a file upload) is sent as it is, with its own content type. */
async function request<T>(method: string, path: string, body?: unknown, contentType = "application/json"): Promise<T> {
  const raw = body instanceof Blob;
  const res = await fetch(`${API_PREFIX}${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": contentType },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;

  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? `HTTP_${res.status}`,
      err?.message ?? `Request failed (${res.status})`,
      err?.fields,
    );
  }
  return data as T;
}

/**
 * Signing out with a video open: the player saves its position first (onBeforeSignOut), sign-out waits for
 * saves still on their way, and saves after that are skipped (they'd only be refused).
 */
const beforeSignOut = new Set<() => void>();
const pendingSaves = new Set<Promise<unknown>>();
let signedOut = false;

export function onBeforeSignOut(fn: () => void): () => void {
  beforeSignOut.add(fn);
  return () => void beforeSignOut.delete(fn);
}

async function signOut(): Promise<void> {
  for (const fn of beforeSignOut) fn();
  await Promise.all(pendingSaves);
  signedOut = true;
  return request<void>("POST", "/auth/logout");
}

function signedIn<T extends { user: PublicUser }>(res: T): T {
  signedOut = false;
  return res;
}

export const api = {
  authStatus: () => request<AuthStatus>("GET", "/auth/status"),
  me: () => request<{ user: PublicUser }>("GET", "/auth/me"),
  login: (input: LoginRequest) =>
    request<LoginResult>("POST", "/auth/login", input).then((res) => ("user" in res ? signedIn(res) : res)),
  loginTotp: (code: string) => request<{ user: PublicUser }>("POST", "/auth/login/totp", { code }).then(signedIn),
  setup: (input: SetupRequest) => request<{ user: PublicUser }>("POST", "/auth/setup", input).then(signedIn),
  logout: signOut,
  totpStart: () => request<{ secret: string; uri: string }>("POST", "/auth/totp/start"),
  totpConfirm: (code: string) => request<{ recoveryCodes: string[] }>("POST", "/auth/totp/confirm", { code }),
  totpDisable: (input: DisableTotpRequest) => request<{ totpEnabled: boolean }>("POST", "/auth/totp/disable", input),
  users: () => request<{ users: AccountSummary[] }>("GET", "/settings/users"),
  createUser: (input: CreateUserRequest) => request<{ user: AccountSummary }>("POST", "/settings/users", input),
  deleteUser: (id: string) => request<void>("DELETE", `/settings/users/${id}`),
  unlockUser: (id: string) => request<{ locked: boolean }>("POST", `/settings/users/${id}/unlock`),
  disableUserTotp: (id: string) => request<{ totpEnabled: boolean }>("POST", `/settings/users/${id}/totp/disable`),

  search: (query: URLSearchParams) => request<SearchResponse>("GET", `/search?${query}`),

  discover: () => request<DiscoverResponse>("GET", "/discover"),
  recommended: () => request<RecommendedResponse>("GET", "/discover/recommended"),

  downloads: {
    list: () => request<DownloadView[]>("GET", "/downloads"),
    clientStatus: () => request<{ configured: boolean; paused: TorrentPauseNotice | null }>("GET", "/downloads/client-status"),
    add: (resultId: string) => request<DownloadView>("POST", "/downloads", { resultId }),
    pause: (id: string) => request<DownloadView>("POST", `/downloads/${id}/pause`),
    resume: (id: string) => request<DownloadView>("POST", `/downloads/${id}/resume`),
    organize: (id: string) => request<DownloadView>("POST", `/downloads/${id}/organize`),
    remove: (id: string, deleteFiles: boolean) =>
      request<void>("DELETE", `/downloads/${id}?deleteFiles=${deleteFiles}`),
  },

  library: {
    list: (query: URLSearchParams) => request<LibraryItemSummary[]>("GET", `/library?${query}`),
    detail: (id: string) => request<LibraryItemDetail>("GET", `/library/${id}`),
    remove: (id: string, deleteFiles: boolean) => request<void>("DELETE", `/library/${id}?deleteFiles=${deleteFiles}`),
    playback: (fileId: string, caps: BrowserCaps) =>
      request<PlaybackInfo>("GET", `/library/files/${fileId}/playback?${capsToQuery(caps)}`),
    matchCandidates: (id: string, query: { q?: string; year?: number }) => {
      const qs = new URLSearchParams();
      if (query.q) qs.set("q", query.q);
      if (query.year) qs.set("year", String(query.year));
      return request<MetadataCandidate[]>("GET", `/library/${id}/match?${qs}`);
    },
    applyMatch: (id: string, provider: MetadataProvider, externalId: string) =>
      request<LibraryItemDetail>("POST", `/library/${id}/match`, { provider, externalId }),
    refreshMetadata: (id: string) => request<{ queued: true }>("POST", `/library/${id}/refresh`),
  },

  /** Your watch progress, watched marks and favorites. */
  watch: {
    /** Fire-and-forget with keepalive, so the last save survives closing the tab. */
    saveProgress: (fileId: string, input: ProgressInput): Promise<unknown> => {
      if (signedOut) return Promise.resolve();
      const save = fetch(`${API_PREFIX}/watch/files/${fileId}/progress`, {
        method: "PUT",
        credentials: "same-origin",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
        .catch(() => undefined)
        .finally(() => pendingSaves.delete(save));
      pendingSaves.add(save);
      return save;
    },
    setItemWatched: (id: string, watched: boolean) => request<void>("PUT", `/watch/items/${id}/watched`, { watched }),
    setSeasonWatched: (id: string, season: number, watched: boolean) =>
      request<void>("PUT", `/watch/items/${id}/seasons/${season}/watched`, { watched }),
    setEpisodeWatched: (id: string, watched: boolean) => request<void>("PUT", `/watch/episodes/${id}/watched`, { watched }),
    continueWatching: () => request<ContinueWatchingEntry[]>("GET", "/watch/continue-watching"),
    setFavorite: (id: string, favorite: boolean) => request<void>(favorite ? "PUT" : "DELETE", `/watch/favorites/${id}`),
  },

  notifications: {
    list: () => request<NotificationsResponse>("GET", "/notifications"),
    markRead: (ids?: string[]) => request<void>("POST", "/notifications/read", ids ? { ids } : {}),
    remove: (id: string) => request<void>("DELETE", `/notifications/${id}`),
    following: () => request<FollowedShowView[]>("GET", "/notifications/follow"),
    setFollowing: (libraryItemId: string, follow: boolean) =>
      request<void>(follow ? "PUT" : "DELETE", `/notifications/follow/${libraryItemId}`),
    settings: () => request<NotificationSettingsView>("GET", "/notifications/settings"),
    saveWebhook: (input: WebhookInput) => request<NotificationSettingsView>("PUT", "/notifications/settings", input),
    testWebhook: (input: WebhookInput) => request<{ ok: true }>("POST", "/notifications/settings/test", input),
    removeWebhook: () => request<void>("DELETE", "/notifications/settings"),
    checkNow: () => request<{ queued: true }>("POST", "/notifications/check"),
    /** Enabled notification plugins, for picking one as your channel. */
    plugins: () => request<NotificationPluginView[]>("GET", "/notifications/plugins"),
  },

  /** Admin: FFmpeg and the conversion encoder. */
  playbackSettings: () => request<PlaybackSettingsView>("GET", "/settings/playback"),

  /** Admin: plugins in PLUGINS_DIR (blueprint §11). */
  plugins: {
    list: () => request<{ dir: string; plugins: PluginView[] }>("GET", "/settings/plugins"),
    setEnabled: (id: string, enabled: boolean) => request<PluginView>("PUT", `/settings/plugins/${id}`, { enabled }),
    /** Installs or updates a plugin from its .zip. */
    install: (file: Blob) => request<PluginInstallResult>("POST", "/settings/plugins", file, "application/zip"),
    remove: (id: string) => request<void>("DELETE", `/settings/plugins/${encodeURIComponent(id)}`),
  },

  metadataSettings: {
    get: () => request<MetadataSettingsView>("GET", "/settings/metadata"),
    save: (tmdbApiKey: string) =>
      request<MetadataSettingsView & { queued: number }>("PUT", "/settings/metadata", { tmdbApiKey }),
    remove: () => request<void>("DELETE", "/settings/metadata"),
  },

  /** URL for <video src>. Same-origin, so the session cookie is sent automatically. */
  streamUrl: (fileId: string) => `${API_PREFIX}/stream/${fileId}`,
  streams: {
    /** Starts an FFmpeg conversion (HLS) of a file for this browser, from startSecs. */
    create: (fileId: string, caps: BrowserCaps, opts: { startSecs: number; audioIndex: number | null }) =>
      request<StreamSessionView>("POST", `/stream/${fileId}/sessions`, {
        ...Object.fromEntries(new URLSearchParams(capsToQuery(caps))),
        startSecs: opts.startSecs,
        ...(opts.audioIndex !== null ? { audioIndex: opts.audioIndex } : {}),
      }),
    /** Fire-and-forget: survives the page being closed. */
    stop: (sessionId: string) => {
      void fetch(`${API_PREFIX}/stream/sessions/${sessionId}`, { method: "DELETE", credentials: "same-origin", keepalive: true }).catch(() => {});
    },
  },

  /** Watching a search result while it downloads (preview streaming). */
  previews: {
    support: () => request<PreviewSupport>("GET", "/stream/preview/support"),
    start: (body: { resultId: string } | { infoHash: string; title: string; sizeBytes: number }) =>
      request<PreviewView>("POST", "/stream/preview", body),
    /** Whether anyone is sharing this torrent. The server drops the addresses. */
    swarm: (infoHash: string) => request<{ present: boolean }>("POST", "/stream/preview/swarm", { infoHash }),
    get: (id: string, caps: BrowserCaps) => request<PreviewView>("GET", `/stream/preview/${id}?${capsToQuery(caps)}`),
    selectFile: (id: string, fileIndex: number) => request<PreviewView>("PUT", `/stream/preview/${id}/file`, { fileIndex }),
    createSession: (id: string, caps: BrowserCaps, opts: { startSecs: number; audioIndex: number | null }) =>
      request<StreamSessionView>("POST", `/stream/preview/${id}/sessions`, {
        ...Object.fromEntries(new URLSearchParams(capsToQuery(caps))),
        startSecs: opts.startSecs,
        ...(opts.audioIndex !== null ? { audioIndex: opts.audioIndex } : {}),
      }),
    keep: (id: string) => request<PreviewView>("POST", `/stream/preview/${id}/keep`),
    /** Fire-and-forget: survives the page being closed. */
    stop: (id: string) => {
      void fetch(`${API_PREFIX}/stream/preview/${id}`, { method: "DELETE", credentials: "same-origin", keepalive: true }).catch(() => {});
    },
    settings: () => request<PreviewSettingsView>("GET", "/settings/preview"),
    saveSettings: (enabled: boolean) => request<PreviewSettingsView>("PUT", "/settings/preview", { enabled }),
  },

  /** Admin: this version, the latest release, and installing it. */
  updates: {
    status: () => request<UpdateStatusView>("GET", "/settings/updates"),
    check: () => request<UpdateStatusView>("POST", "/settings/updates/check"),
    save: (enabled: boolean) => request<UpdateStatusView>("PUT", "/settings/updates", { enabled }),
    /** Downloads, checks and installs that release; HiveLive restarts on it (addendum 4). */
    install: (version: string) => request<UpdateStatusView>("POST", "/settings/updates/install", { version }),
  },

  /** URL for <track src>: the subtitle as WebVTT, shifted by offsetMs. */
  subtitleUrl: (fileId: string, trackId: string, offsetMs = 0) =>
    `${API_PREFIX}/stream/${fileId}/subtitles/${trackId}${offsetMs ? `?offset=${offsetMs}` : ""}`,

  subtitles: {
    search: (fileId: string, language: string) =>
      request<SubtitleSearchResult[]>("GET", `/library/files/${fileId}/subtitles/search?language=${language}`),
    download: (fileId: string, result: SubtitleSearchResult) =>
      request<SubtitleTrackView>("POST", `/library/files/${fileId}/subtitles`, {
        fileId: result.fileId,
        language: result.language,
        hearingImpaired: result.hearingImpaired,
      }),
    settings: () => request<SubtitleSettingsView>("GET", "/settings/subtitles"),
    saveSettings: (input: SubtitleSettingsInput) => request<SubtitleSettingsView>("PUT", "/settings/subtitles", input),
    removeSettings: () => request<void>("DELETE", "/settings/subtitles"),
  },

  /** The library folder and the folder browser that picks it, and finishing first run (admin). */
  libraryFolder: {
    get: () => request<LibraryFolderView>("GET", "/settings/library"),
    save: (input: LibraryFolderInput) => request<LibraryFolderView>("PUT", "/settings/library", input),
    check: (mediaRoot: string) => request<FolderCheck>("POST", "/settings/library/check", { mediaRoot }),
    folders: (path: string | null) =>
      request<FolderListing>("GET", `/settings/library/folders${path ? `?path=${encodeURIComponent(path)}` : ""}`),
    createFolder: (input: CreateFolderInput) => request<{ path: string }>("POST", "/settings/library/folders", input),
    finishFirstRun: () => request<void>("POST", "/settings/library/first-run/finish"),
  },

  downloadClient: {
    get: () => request<DownloadClientSettingsView>("GET", "/settings/download-client"),
    save: (input: DownloadClientInput) =>
      request<{ client: DownloadClientView }>("PUT", "/settings/download-client", input),
    remove: () => request<void>("DELETE", "/settings/download-client"),
    test: (input: DownloadClientInput) =>
      request<DownloadClientTestResult>("POST", "/settings/download-client/test", input),
    network: () => request<TorrentNetworkView>("GET", "/settings/download-client/network"),
    saveNetwork: (input: TorrentNetworkInput) => request<TorrentNetworkView>("PUT", "/settings/download-client/network", input),
  },

  indexers: {
    list: () => request<IndexerView[]>("GET", "/settings/indexers"),
    create: (input: IndexerInput) => request<IndexerView>("POST", "/settings/indexers", input),
    update: (id: string, input: IndexerUpdate) => request<IndexerView>("PATCH", `/settings/indexers/${id}`, input),
    remove: (id: string) => request<void>("DELETE", `/settings/indexers/${id}`),
    test: (input: IndexerInput) => request<IndexerTestResult>("POST", "/settings/indexers/test", input),
    testSaved: (id: string) => request<IndexerTestResult>("POST", `/settings/indexers/${id}/test`),
  },

  p2pIndex: {
    settings: () => request<P2pIndexSettingsView>("GET", "/settings/p2p-index"),
    save: (input: P2pSettingsUpdate) => request<P2pIndexSettingsView>("PUT", "/settings/p2p-index", input),
    publish: () => request<{ queued: true }>("POST", "/settings/p2p-index/sync"),
  },
};
