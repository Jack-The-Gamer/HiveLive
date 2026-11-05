import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { NotificationsResponse, ServerEvent, WebhookInput } from "@hivelive/shared";
import { api } from "../lib/api";
import { connectRealtime } from "../lib/realtime";

export const notificationKeys = {
  list: ["notifications"] as const,
  following: ["notifications", "following"] as const,
  settings: ["settings", "notifications"] as const,
};

export function useNotifications() {
  return useQuery({ queryKey: notificationKeys.list, queryFn: api.notifications.list });
}

/** New notifications appear in the bell as they're created (blueprint §7: "notify:new-episode"). Mount once. */
export function useNotificationRealtime() {
  const qc = useQueryClient();
  useEffect(() => {
    const socket = connectRealtime();
    const onNew = (e: Extract<ServerEvent, { type: "notification:new" }>) => {
      qc.setQueryData<NotificationsResponse>(notificationKeys.list, (old) =>
        old && !old.items.some((n) => n.id === e.notification.id)
          ? { items: [e.notification, ...old.items].slice(0, 50), unread: old.unread + 1 }
          : old,
      );
      // An episode landing in the library also changes its title page.
      if (e.notification.libraryItemId) void qc.invalidateQueries({ queryKey: ["library", "item", e.notification.libraryItemId] });
    };
    // Missed some while disconnected: catch up.
    const onConnect = () => void qc.invalidateQueries({ queryKey: notificationKeys.list });
    socket.on("notification:new", onNew);
    socket.on("connect", onConnect);
    return () => {
      socket.off("notification:new", onNew);
      socket.off("connect", onConnect);
    };
  }, [qc]);
}

export function useNotificationActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: notificationKeys.list });
  return {
    markRead: useMutation({
      mutationFn: (ids?: string[]) => api.notifications.markRead(ids),
      // Optimistic: the badge clears as soon as you open the list.
      onMutate: (ids) =>
        qc.setQueryData<NotificationsResponse>(notificationKeys.list, (old) =>
          old && {
            items: old.items.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n)),
            unread: ids ? old.items.filter((n) => !n.read && !ids.includes(n.id)).length : 0,
          },
        ),
      onSettled: refresh,
    }),
    remove: useMutation({ mutationFn: (id: string) => api.notifications.remove(id), onSettled: refresh }),
  };
}

export function useFollowing() {
  return useQuery({ queryKey: notificationKeys.following, queryFn: api.notifications.following });
}

export function useSetFollowing(libraryItemId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (follow: boolean) => api.notifications.setFollowing(libraryItemId, follow),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["library", "item", libraryItemId] });
      void qc.invalidateQueries({ queryKey: notificationKeys.following });
    },
  });
}

export function useNotificationSettings() {
  return useQuery({ queryKey: notificationKeys.settings, queryFn: api.notifications.settings });
}

export function useWebhookActions() {
  const qc = useQueryClient();
  return {
    save: useMutation({
      mutationFn: (input: WebhookInput) => api.notifications.saveWebhook(input),
      onSuccess: (view) => qc.setQueryData(notificationKeys.settings, view),
    }),
    test: useMutation({ mutationFn: (input: WebhookInput) => api.notifications.testWebhook(input) }),
    remove: useMutation({
      mutationFn: () => api.notifications.removeWebhook(),
      onSuccess: () => qc.setQueryData(notificationKeys.settings, { webhook: null }),
    }),
    checkNow: useMutation({ mutationFn: () => api.notifications.checkNow() }),
  };
}
