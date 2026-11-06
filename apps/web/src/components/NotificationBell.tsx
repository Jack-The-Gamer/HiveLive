import { Bell, Play, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import type { NotificationView } from "@hivelive/shared";
import { useNotificationActions, useNotifications } from "../hooks/useNotifications";
import { formatRelative } from "../lib/format";

function href(n: NotificationView): string | null {
  if (!n.link) return null;
  if (n.link.kind === "play") return `/watch/${n.link.fileId}`;
  if (n.link.kind === "search") return `/search?q=${encodeURIComponent(n.link.q)}`;
  return `/library/${n.link.libraryItemId}`;
}

function Item({ n, onOpen, onRemove }: { n: NotificationView; onOpen: () => void; onRemove: () => void }) {
  const to = href(n);
  const action = n.link?.kind === "play" ? "Play" : n.link?.kind === "search" ? "Find downloads" : "Open";
  return (
    <li className={`flex gap-3 p-3 ${n.read ? "" : "bg-amber-400/5"}`}>
      {n.posterUrl ? (
        <img src={n.posterUrl} alt="" className="aspect-[2/3] w-10 shrink-0 rounded bg-zinc-800 object-cover" />
      ) : (
        <div className="aspect-[2/3] w-10 shrink-0 rounded bg-zinc-800" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {!n.read && <span className="mr-1.5 inline-block size-1.5 rounded-full bg-amber-400 align-middle" role="img" aria-label="Unread" />}
          {n.title}
        </p>
        {n.body && <p className="truncate text-xs text-zinc-400">{n.body}</p>}
        <div className="mt-1 flex items-center gap-3 text-xs">
          <span className="text-zinc-500">{formatRelative(n.createdAt)}</span>
          {to && (
            <Link to={to} onClick={onOpen} className="inline-flex items-center gap-1 font-medium text-amber-300 hover:underline">
              {n.link?.kind === "play" ? <Play className="size-3" aria-hidden="true" /> : n.link?.kind === "search" ? <Search className="size-3" aria-hidden="true" /> : null}
              {action}
            </Link>
          )}
        </div>
      </div>
      <button type="button" onClick={onRemove} className="self-start rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200" aria-label={`Dismiss: ${n.title}`}>
        <X className="size-3.5" />
      </button>
    </li>
  );
}

/** The bell: unread count, and a panel of notifications (new episodes of shows you follow). */
export function NotificationBell() {
  const { data } = useNotifications();
  const { markRead, remove } = useNotificationActions();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const unread = data?.unread ?? 0;

  // Close on Escape or a click outside.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && (setOpen(false), button.current?.focus());
    const onClick = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    // Opening the list counts as seeing what's in it.
    if (next && unread > 0) markRead.mutate(undefined);
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        className="relative rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
      >
        <Bell className="size-5" />
        {unread > 0 && (
          <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] leading-4 font-bold text-zinc-950">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {/* In a portal: the sidebar is sticky (its own stacking context), which would put page content on top. */}
      {open &&
        createPortal(
        <div
          ref={panel}
          role="dialog"
          aria-label="Notifications"
          className="fixed inset-x-3 top-14 z-40 max-h-[70dvh] overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl md:inset-x-auto md:top-4 md:left-64 md:w-96"
        >
          <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
            <h2 className="text-sm font-semibold">Notifications</h2>
            <Link to="/settings#notifications" onClick={() => setOpen(false)} className="text-xs text-zinc-400 hover:text-zinc-100">
              Settings
            </Link>
          </div>
          {data && data.items.length > 0 ? (
            <ul className="max-h-[calc(70dvh-3rem)] divide-y divide-zinc-800 overflow-y-auto">
              {data.items.map((n) => (
                <Item key={n.id} n={n} onOpen={() => setOpen(false)} onRemove={() => remove.mutate(n.id)} />
              ))}
            </ul>
          ) : (
            <p className="p-6 text-center text-sm text-zinc-400">
              Nothing yet. Follow a show from its page to hear about new episodes.
            </p>
          )}
        </div>,
          document.body,
        )}
    </>
  );
}
