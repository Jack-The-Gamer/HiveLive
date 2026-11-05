import { Compass, Download, Library } from "lucide-react";
import { createBrowserRouter, Navigate } from "react-router";
import { AppLayout } from "./components/AppLayout";
import { GuestOnly, RequireAuth } from "./components/RouteGuards";
import { ComingSoonPage } from "./pages/ComingSoonPage";
import { LoginPage } from "./pages/LoginPage";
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
          {
            path: "/library",
            element: (
              <ComingSoonPage
                title="Library"
                icon={Library}
                phase="Phase 1"
                description="Your permanent collection, organized into clean folders with posters, ratings and episode lists."
              />
            ),
          },
          {
            path: "/downloads",
            element: (
              <ComingSoonPage
                title="Downloads"
                icon={Download}
                phase="Phase 1"
                description="Live progress for everything downloading through your qBittorrent client."
              />
            ),
          },
          { path: "/settings", element: <SettingsPage /> },
        ],
      },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);
