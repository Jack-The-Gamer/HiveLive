import { Navigate, Outlet, useLocation } from "react-router";
import { useAuthStatus, useCurrentUser } from "../hooks/useAuth";
import { FormAlert, Spinner } from "./ui";

function LoadError() {
  return (
    <div className="mx-auto max-w-md p-8">
      <FormAlert>Can't reach the HiveLive server. Check that the API is running, then reload.</FormAlert>
    </div>
  );
}

/** Pages behind sign-in. Sends visitors to first-run setup or login as needed. */
export function RequireAuth() {
  const status = useAuthStatus();
  const me = useCurrentUser();
  const location = useLocation();

  if (status.isError || me.isError) return <LoadError />;
  if (status.isPending || me.isPending) return <Spinner />;
  if (status.data.setupRequired) return <Navigate to="/setup" replace />;
  if (!me.data) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  // An admin who hasn't finished first-run setup goes there first (addendum 2, phase E).
  if (status.data.firstRun && location.pathname !== "/welcome") return <Navigate to="/welcome" replace />;
  return <Outlet />;
}

/**
 * Login and setup pages. Once signed in (already, or by submitting the form),
 * sends the user back to the page they originally asked for.
 */
export function GuestOnly() {
  const status = useAuthStatus();
  const me = useCurrentUser();
  const location = useLocation();

  if (status.isError || me.isError) return <LoadError />;
  if (status.isPending || me.isPending) return <Spinner />;
  if (me.data) {
    const from = (location.state as { from?: string } | null)?.from ?? "/";
    return <Navigate to={from} replace />;
  }
  return <Outlet />;
}
