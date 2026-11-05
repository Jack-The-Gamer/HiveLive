import { Compass } from "lucide-react";
import { createBrowserRouter, Navigate } from "react-router";
import { AppLayout } from "./components/AppLayout";
import { GuestOnly, RequireAuth } from "./components/RouteGuards";
import { ComingSoonPage } from "./pages/ComingSoonPage";
import { DownloadsPage } from "./pages/DownloadsPage";
import { LibraryItemPage } from "./pages/LibraryItemPage";
import { LibraryPage } from "./pages/LibraryPage";
import { LoginPage } from "./pages/LoginPage";
import { PlayerPage } from "./pages/PlayerPage";
import { SearchPage } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SetupPage } from "./pages/SetupPage";

export const router = createBrowserRouter([
  {
    element: <GuestOnly />,
    children: [
      { path: "/login", element: <LoginPage /> },
      { path: "/setup", element: <SetupPage /> },
    ],
  },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <Navigate to="/discover" replace /> },
          {
            path: "/discover",
            element: (
              <ComingSoonPage
                title="Discover"
                icon={Compass}
                phase="Phase 2"
                description="Trending movies, shows and anime, plus recommendations based on what you watch."
              />
            ),
          },
          { path: "/search", element: <SearchPage /> },
          { path: "/library", element: <LibraryPage /> },
          { path: "/library/:id", element: <LibraryItemPage /> },
          { path: "/watch/:fileId", element: <PlayerPage /> },
          { path: "/downloads", element: <DownloadsPage /> },
          { path: "/settings", element: <SettingsPage /> },
        ],
      },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);
