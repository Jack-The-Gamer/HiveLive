import { Compass, Download, Library, LogOut, Search, Settings, type LucideIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useCurrentUser, useLogout } from "../hooks/useAuth";
import { useRealtimeSync } from "../hooks/useDownloads";
import { useNotificationRealtime } from "../hooks/useNotifications";
import { useWatchRealtime } from "../hooks/useWatch";
import { Logo } from "./Logo";
import { NotificationBell } from "./NotificationBell";
import { UpdateNotice } from "./UpdateNotice";
import { UpdateProgress } from "./UpdateProgress";

export const NAV_ITEMS: Array<{ to: string; label: string; icon: LucideIcon }> = [
  { to: "/discover", label: "Discover", icon: Compass },
  { to: "/search", label: "Search", icon: Search },
  { to: "/library", label: "Library", icon: Library },
  { to: "/downloads", label: "Downloads", icon: Download },
  { to: "/settings", label: "Settings", icon: Settings },
];

function navClass({ isActive }: { isActive: boolean }) {
  return `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
    isActive ? "bg-amber-400/10 text-amber-300" : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
  }`;
}

export function AppLayout() {
  useRealtimeSync();
  useWatchRealtime();
  useNotificationRealtime();
  const { data: user } = useCurrentUser();
  const logout = useLogout();
  const navigate = useNavigate();

  const signOut = () => logout.mutate(undefined, { onSettled: () => navigate("/login", { replace: true }) });

  // After moving to another page, put keyboard and screen-reader focus at the top of its content (not on
  // the link that was clicked, which may be in a menu far away). Not on the first page load.
  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const shownPath = useRef(pathname);
  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    main.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div className="min-h-dvh md:flex">
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          main.current?.focus();
        }}
        className="sr-only z-50 rounded-lg bg-amber-400 text-sm font-semibold text-zinc-950 focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950 p-4 md:flex">
        <div className="flex items-center justify-between">
          <Logo className="px-2 py-1 text-lg" />
          <NotificationBell />
        </div>
        <nav className="mt-8 flex flex-1 flex-col gap-1" aria-label="Main">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={navClass}>
              <Icon className="size-4" aria-hidden="true" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center justify-between gap-2 border-t border-zinc-800 pt-4">
          <div className="min-w-0 px-2">
            <p className="truncate text-sm font-medium">{user?.username}</p>
            <p className="text-xs text-zinc-500">{user?.role === "ADMIN" ? "Admin" : "Member"}</p>
          </div>
          <button
            onClick={signOut}
            className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="size-4" />
          </button>
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="flex items-center justify-between border-b border-zinc-800 px-4 py-3 md:hidden">
        <Logo />
        <div className="ml-auto">
          <NotificationBell />
        </div>
        <button
          onClick={signOut}
          className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          aria-label="Sign out"
        >
          <LogOut className="size-4" />
        </button>
      </header>

      <main ref={main} id="main" tabIndex={-1} className="min-w-0 flex-1 px-4 pt-6 pb-24 focus:outline-none md:px-10 md:py-10">
        <UpdateNotice isAdmin={user?.role === "ADMIN"} />
        <Outlet />
      </main>
      <UpdateProgress isAdmin={user?.role === "ADMIN"} />

      {/* Mobile bottom tabs */}
      <nav
        className="fixed inset-x-0 bottom-0 grid grid-cols-5 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur md:hidden"
        aria-label="Main"
      >
        {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) =>
              `flex flex-col items-center gap-1 py-2.5 text-[11px] ${isActive ? "text-amber-300" : "text-zinc-500"}`
            }
          >
            <Icon className="size-5" aria-hidden="true" />
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
