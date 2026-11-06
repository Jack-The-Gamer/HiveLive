import { useEffect } from "react";

/** The browser tab's title, which screen readers announce when the page changes: "Search · HiveLive". */
export function usePageTitle(title: string | null | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · HiveLive` : "HiveLive";
  }, [title]);
}
