import { createBrowserRouter, Navigate } from "react-router";
import { AppLayout } from "./components/AppLayout";
import { GuestOnly, RequireAuth } from "./components/RouteGuards";
import { DiscoverPage } from "./pages/DiscoverPage";
import { DownloadsPage } from "./pages/DownloadsPage";
import { LibraryItemPage } from "./pages/LibraryItemPage";
import { LibraryPage } from "./pages/LibraryPage";
import { LoginPage } from "./pages/LoginPage";
import { PlayerPage } from "./pages/PlayerPage";
import { PreviewPage } from "./pages/PreviewPage";
import { SearchPage } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SetupPage } from "./pages/SetupPage";
import { WelcomePage } from "./pages/WelcomePage";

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
      // First run, after the admin account (outside the app's layout: nothing else to do yet).
      { path: "/welcome", element: <WelcomePage /> },
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <Navigate to="/discover" replace /> },
          { path: "/discover", element: <DiscoverPage /> },
          { path: "/search", element: <SearchPage /> },
          { path: "/library", element: <LibraryPage /> },
          { path: "/library/:id", element: <LibraryItemPage /> },
          { path: "/watch/:fileId", element: <PlayerPage /> },
          { path: "/preview/:id", element: <PreviewPage /> },
          { path: "/downloads", element: <DownloadsPage /> },
          { path: "/settings", element: <SettingsPage /> },
        ],
      },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);
