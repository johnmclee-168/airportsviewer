"use client";
/**
 * RefreshIndicator
 * Thin indeterminate progress bar pinned under the header while airports load
 * with content already on screen: a new search whose results replace the ones
 * shown, or a refresh (Retry / back online) of the loaded pages. The first load
 * has its own loading screen, and "load more" has its own spinner at the end of
 * the list, so neither shows this bar.
 */
import { useAirports } from "@/context/AirportsProvider";
import { useFeedSnapshot } from "@/hooks/useAirportFeed";

export function RefreshIndicator() {
  const { feed, isUpdating } = useAirports();
  const { pending } = useFeedSnapshot(feed);
  if (!isUpdating && pending !== "refresh") return null;
  return (
    <div
      role="progressbar"
      aria-label={isUpdating ? "Searching airports" : "Refreshing airports"}
      className="fixed inset-x-0 top-14 z-30 h-0.5 overflow-hidden bg-brand-soft"
    >
      <div className="h-full w-full origin-left animate-indeterminate bg-brand" />
    </div>
  );
}
