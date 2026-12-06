"use client";
/**
 * RefreshIndicator
 * Thin indeterminate progress bar pinned under the header while airports are
 * being refreshed in the background (data is already on screen, so a full
 * loading screen would be disruptive).
 */
import { useAirportsStore } from "@/context/AirportsProvider";
import { selectStatus } from "@/stores/airportsStore";

export function RefreshIndicator() {
  // Two primitive selectors: this re-renders only when either value flips.
  const isFetching = useAirportsStore((s) => s.isFetching);
  const status = useAirportsStore(selectStatus);
  if (!isFetching || status !== "success") return null;
  return (
    <div
      role="progressbar"
      aria-label="Refreshing airports"
      className="fixed inset-x-0 top-14 z-30 h-0.5 overflow-hidden bg-brand-soft"
    >
      <div className="h-full w-full origin-left animate-indeterminate bg-brand" />
    </div>
  );
}
