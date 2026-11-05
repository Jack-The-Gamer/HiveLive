import { z } from "zod";

/**
 * Following shows and in-app notifications (blueprint §5.2 NotificationService, Phase 4):
 *   episode-aired  a new episode of a show you follow has aired (and isn't in the library yet)
 *   episode-added  an episode of a show you follow arrived in the library
 */
export const NOTIFICATION_KINDS = ["episode-aired", "episode-added"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Where a notification takes you. */
export type NotificationLink =
  | { kind: "play"; fileId: string }
  | { kind: "search"; q: string }
  | { kind: "title"; libraryItemId: string };

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string | null;
  createdAt: string;
  read: boolean;
  libraryItemId: string | null;
  posterUrl: string | null;
  link: NotificationLink | null;
}

export interface FollowedShowView {
  id: string;
  title: string;
  posterUrl: string | null;
  /** "airing" | "ended" | "upcoming", or null before the first check. */
  airingStatus: string | null;
}

export interface NotificationsResponse {
  items: NotificationView[];
  unread: number;
}

/** No ids: mark everything read. */
export const markReadSchema = z.object({ ids: z.array(z.string().min(1).max(64)).max(200).optional() });

export const WEBHOOK_TYPES = ["discord", "ntfy", "json"] as const;
export type WebhookType = (typeof WEBHOOK_TYPES)[number];
export const WEBHOOK_TYPE_LABELS: Record<WebhookType, string> = {
  discord: "Discord",
  ntfy: "ntfy",
  json: "Other (JSON POST)",
};

const builtInWebhookSchema = z.object({
  type: z.enum(WEBHOOK_TYPES),
  url: z
    .string()
    .trim()
    .max(500)
    .url("Enter the full webhook address, starting with https://")
    .refine((u) => /^https?:\/\//i.test(u), "Webhooks must use http:// or https://"),
});

/** A notification plugin (blueprint §11) and the values for its configFields. */
const pluginWebhookSchema = z.object({
  type: z.custom<`plugin:${string}`>((v) => typeof v === "string" && /^plugin:[a-z0-9][a-z0-9-]{1,40}$/.test(v)),
  config: z
    .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/), z.string().max(1000))
    .refine((c) => Object.keys(c).length <= 10, "Too many settings"),
});

export const webhookInputSchema = z.union([builtInWebhookSchema, pluginWebhookSchema]);
export type WebhookInput = z.infer<typeof webhookInputSchema>;
export type BuiltInWebhookInput = z.infer<typeof builtInWebhookSchema>;

export interface NotificationSettingsView {
  /** The URL itself is write-only (it usually contains a secret token); only its host is shown. */
  webhook: { type: WebhookType | `plugin:${string}`; host: string } | null;
}

/** The message a webhook receives. */
export interface WebhookMessage {
  title: string;
  body: string | null;
  /** Absolute link into HiveLive, when the server knows its own address. */
  url: string | null;
}

/** Pushed to the user's open tabs when a notification is created. */
export interface NotificationEvent {
  type: "notification:new";
  userId: string;
  notification: NotificationView;
}
