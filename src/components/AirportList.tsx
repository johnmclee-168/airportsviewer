"use client";
/**
 * AirportList
 * The master screen: a searchable, filterable list of airports that loads from
 * the paginated v2 API as the user scrolls.
 *
 * - First visit: the loading screen shows until page 1 (50 airports, ~6 KB)
 *   arrives, instead of waiting for all ~7,200 airports.
 * - Infinite scroll: an IntersectionObserver watches a sentinel below the last
 *   row with a generous margin (PREFETCH_MARGIN). When it comes near, the feed
 *   appends the next page, which read-ahead has usually already downloaded,
 *   so new rows are in place before the user reaches them. The observer is
 *   re-armed after every page, so a tall screen keeps filling until the
 *   viewport plus margin is covered. A "Show more" button stays as a fallback
 *   (no IntersectionObserver, keyboard users).
 * - Search and filters run on the server (debounced) and page the same way.
 *   While a new search loads, the previous results stay visible.
 * - A failed page keeps everything loaded so far and offers a retry in place.
 * - Tapping a row opens its detail page and marks it selected; the selection is
 *   highlighted and scrolled back into view when the user returns.
 */
import { useCallback, useEffect, useRef } from "react";
import { useAirports } from "@/context/AirportsProvider";
import { useFeedSnapshot } from "@/hooks/useAirportFeed";
import type { AirportFeed, FeedSnapshot } from "@/lib/airports/v2/feed";
import { PAGE_SIZE } from "@/lib/airports/v2/client";
import type { AirportSummary } from "@/lib/airports/v2/types";
import { AirportFilters } from "./AirportFilters";
import { AirportListItem } from "./AirportListItem";
import { ErrorState } from "./ErrorState";
import { LoadingScreen, SkeletonList } from "./LoadingScreen";
import { SearchBox } from "./SearchBox";

/** Start loading the next page when the end of the list is within ~2 screens. */
export const PREFETCH_MARGIN = "0px 0px 1500px 0px";
const STAGGERED_ROWS = 12;
const STAGGER_STEP_MS = 25;

/**
 * Header count: "7,189 airports" for the full list, "12 of 7,189" for a search
 * (or "12 airports" if the full list's total isn't known).
 */
export function countLabel(total: number, outOf: number | null): string {
  return outOf === null
    ? `${total.toLocaleString()} airports`
    : `${total.toLocaleString()} of ${outOf.toLocaleString()}`;
}

/** Rows cascade in as each page appears; rows beyond the first dozen appear at once. */
function staggerDelay(index: number): number {
  const positionInPage = index % PAGE_SIZE;
  return positionInPage < STAGGERED_ROWS ? positionInPage * STAGGER_STEP_MS : 0;
}

export function AirportList() {
  const {
    browseFeed,
    feed,
    isUpdating,
    query,
    setQuery,
    filters,
    setFilters,
    selectedCode,
    selectAirport,
    details,
  } = useAirports();
  const browse = useFeedSnapshot(browseFeed);
  const snapshot = useFeedSnapshot(feed);
  const isBrowsing = feed === browseFeed;

  const handleSelect = useCallback(
    (airport: AirportSummary) => selectAirport(airport.code),
    [selectAirport],
  );
  const handlePrefetch = useCallback((code: string) => details.prefetch(code), [details]);
  const retry = useCallback(() => void feed.reload(), [feed]);

  // Nothing to show yet: the full-screen loader or error (the brief's "Loading" screen).
  if (isBrowsing && browse.status === "loading") return <LoadingScreen />;
  if (isBrowsing && browse.status === "error" && browse.error) {
    return <ErrorState error={browse.error} onRetry={retry} />;
  }

  const total = snapshot.totalItems ?? 0;
  const count = countLabel(total, isBrowsing ? null : browse.totalItems);

  return (
    <section
      aria-labelledby="airports-heading"
      aria-busy={isUpdating}
      className="flex animate-fade-in flex-col gap-3"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h1 id="airports-heading" className="text-2xl font-semibold tracking-tight">
          Airports
        </h1>
        <p className="text-sm text-muted" aria-live="polite">
          {snapshot.status === "ready" ? count : ""}
        </p>
      </div>
      <SearchBox value={query} onChange={setQuery} />
      <AirportFilters value={filters} onChange={setFilters} />
      <div className={`transition-opacity duration-200 ${isUpdating ? "opacity-60" : ""}`}>
        {snapshot.status === "loading" ? (
          <SkeletonList rows={6} />
        ) : snapshot.status === "error" && snapshot.error ? (
          <ErrorState error={snapshot.error} onRetry={retry} />
        ) : snapshot.items.length === 0 ? (
          <p className="rounded-2xl border border-border bg-surface px-4 py-10 text-center text-muted">
            {query.trim()
              ? `No airports match “${query.trim()}”.`
              : "No airports match these filters."}
          </p>
        ) : (
          <AirportResults
            feed={feed}
            snapshot={snapshot}
            total={total}
            selectedCode={selectedCode}
            onSelect={handleSelect}
            onPrefetch={handlePrefetch}
          />
        )}
      </div>
    </section>
  );
}

interface AirportResultsProps {
  feed: AirportFeed;
  snapshot: FeedSnapshot;
  /** Total matching airports (the snapshot's totalItems, known once a page has loaded). */
  total: number;
  selectedCode: string | null;
  onSelect: (airport: AirportSummary) => void;
  onPrefetch: (code: string) => void;
}

/** The loaded rows plus the infinite-scroll sentinel (or the end-of-list note). */
function AirportResults({
  feed,
  snapshot,
  total,
  selectedCode,
  onSelect,
  onPrefetch,
}: AirportResultsProps) {
  const { items, hasMore, pending, error } = snapshot;
  const listRef = useRef<HTMLUListElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  // Don't auto-retry a failed page in a loop; the user retries with the button.
  const autoLoad = hasMore && !error;
  const loadMore = useCallback(() => void feed.loadMore(), [feed]);

  // Bring the remembered selection back into view (e.g. after returning from details).
  useEffect(() => {
    const selected = listRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
    selected?.scrollIntoView?.({ block: "center" });
    // Only on mount: later selections are made by the user, who can already see the row.
  }, []);

  // Re-armed after each page (items.length): a fresh observer reports straight away
  // whether the sentinel is still near, so the list keeps filling a tall screen.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!autoLoad || !sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        // The sentinel is within PREFETCH_MARGIN of the viewport: show the next page.
        // loadMore() is a no-op while a page is already on its way.
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      // Extend the viewport downwards, so loading starts ~2 screens before the end.
      { rootMargin: PREFETCH_MARGIN },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [autoLoad, loadMore, items.length]);

  // For the "Show more (N remaining)" fallback button.
  const remaining = Math.max(0, total - items.length);

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">
      <ul ref={listRef} aria-label="Airports" className="divide-y divide-border">
        {items.map((airport, index) => (
          <AirportListItem
            key={airport.code}
            airport={airport}
            selected={airport.code === selectedCode}
            onSelect={onSelect}
            onPrefetch={onPrefetch}
            enterDelayMs={staggerDelay(index)}
          />
        ))}
      </ul>
      {hasMore ? (
        <div
          ref={sentinelRef}
          aria-live="polite"
          data-testid="load-more"
          className="border-t border-border p-3 text-center text-sm"
        >
          {pending === "more" ? (
            <span className="inline-flex items-center gap-2 text-muted">
              <span
                aria-hidden="true"
                className="h-4 w-4 animate-spin rounded-full border-2 border-brand/30 border-t-brand"
              />
              Loading more airports…
            </span>
          ) : error ? (
            <span className="text-muted">
              Couldn’t load more airports.{" "}
              <button
                type="button"
                onClick={loadMore}
                className="font-medium text-brand underline-offset-2 hover:underline"
              >
                Try again
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={loadMore}
              className="rounded-full px-4 py-2 font-medium text-brand hover:bg-brand-soft"
            >
              Show more ({remaining.toLocaleString()} remaining)
            </button>
          )}
        </div>
      ) : items.length > PAGE_SIZE ? (
        <p
          data-testid="end-of-list"
          className="border-t border-border p-3 text-center text-sm text-muted"
        >
          That’s all {items.length.toLocaleString()} airports.
        </p>
      ) : null}
    </div>
  );
}
