"use client";
/**
 * AirportsProvider
 * Client-side store for the paginated airport list, mounted once in the root
 * layout so everything loaded survives navigation between the list and the
 * detail pages.
 *
 * Data flow (v2 API, see doc/frontend-pagination.md):
 * 1. On start-up the full list's first page (50 airports, ~6 KB) is requested
 *    from GET /api/v2/airports; later pages load as the list is scrolled.
 * 2. Typing in the search box (debounced) or picking a filter switches to a
 *    feed for GET /api/v2/airports/search. While its first page loads, the
 *    previous results stay on screen (`isUpdating`); then they are swapped.
 * 3. Feeds are kept per query (FeedRegistry), so clearing a search or coming
 *    back from a detail page shows the list instantly, scrolled where it was.
 * 4. Airport details come one at a time from GET /api/v2/airports/[code]
 *    (AirportDetails), prefetched when a row is hovered, focused or pressed.
 *    Every airport seen in a list page is remembered (findSummary) so the detail
 *    page can show its name straight away.
 * 5. List pages and details are saved for offline use; when the browser comes
 *    back online, failed or stale data is refreshed automatically.
 *
 * It also remembers the selected airport (highlighted in the list), the search
 * text and the filters.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useFeedSnapshot } from "@/hooks/useAirportFeed";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import type { Airport } from "@/lib/airports/types";
import {
  BROWSE_QUERY,
  feedKey,
  fetchDetail,
  fetchPage,
  type FeedQuery,
  type Fetched,
} from "@/lib/airports/v2/client";
import { AirportDetails } from "@/lib/airports/v2/details";
import { AirportFeed, FeedRegistry } from "@/lib/airports/v2/feed";
import { createDefaultCache, type ResponseCache } from "@/lib/airports/v2/responseCache";
import type { AirportPageBody, AirportSummary, AirportType } from "@/lib/airports/v2/types";

/** How long the search box must be idle before a search request is sent. */
export const SEARCH_DEBOUNCE_MS = 250;

export interface AirportFilters {
  type: AirportType | null;
  region: string | null;
}

export const NO_FILTERS: AirportFilters = { type: null, region: null };

export interface AirportsContextValue {
  /** Search box text, as typed. */
  query: string;
  setQuery: (query: string) => void;
  filters: AirportFilters;
  setFilters: (filters: AirportFilters) => void;
  /** The whole list (no search, no filters). Always loaded; its total is "N airports". */
  browseFeed: AirportFeed;
  /** The feed the list shows: the current query's, or the previous one while it loads. */
  feed: AirportFeed;
  /** True while a new search's first page is loading and the previous results are shown. */
  isUpdating: boolean;
  details: AirportDetails;
  /** The list summary of an airport seen in any loaded page, for an instant detail header. */
  findSummary: (code: string) => AirportSummary | undefined;
  selectedCode: string | null;
  selectAirport: (code: string | null) => void;
}

const AirportsContext = createContext<AirportsContextValue | null>(null);

export type PageLoaderFn = (
  query: FeedQuery,
  page: number,
  signal: AbortSignal,
) => Promise<Fetched<AirportPageBody>>;
export type DetailLoaderFn = (code: string) => Promise<Fetched<Airport | null>>;

export interface AirportsProviderProps {
  children: React.ReactNode;
  /** Injectable for tests; defaults to the /api/v2 client. */
  loadPage?: PageLoaderFn;
  loadDetail?: DetailLoaderFn;
  /** Offline response cache; defaults to Cache Storage in the browser. */
  cache?: ResponseCache;
  searchDelayMs?: number;
}

const BROWSE_KEY = feedKey(BROWSE_QUERY);

/** Creates the long-lived stores once per provider. */
function createStores({ loadPage, loadDetail, cache }: Omit<AirportsProviderProps, "children">) {
  const responseCache = cache ?? createDefaultCache();
  const pageLoader: PageLoaderFn =
    loadPage ?? ((query, page, signal) => fetchPage(query, page, { signal, cache: responseCache }));
  const detailLoader: DetailLoaderFn =
    loadDetail ?? ((code) => fetchDetail(code, { cache: responseCache }));

  const summaries = new Map<string, AirportSummary>();
  const onItems = (items: readonly AirportSummary[]) => {
    for (const airport of items) summaries.set(airport.code, airport);
  };
  const feeds = new FeedRegistry<FeedQuery>(
    feedKey,
    (query) => new AirportFeed((page, signal) => pageLoader(query, page, signal), { onItems }),
    { pinned: (key) => key === BROWSE_KEY },
  );
  return { feeds, summaries, details: new AirportDetails(detailLoader) };
}

export function AirportsProvider({
  children,
  searchDelayMs = SEARCH_DEBOUNCE_MS,
  ...loaders
}: AirportsProviderProps) {
  const [stores] = useState(() => createStores(loaders));
  const [selectedCode, selectAirport] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<AirportFilters>(NO_FILTERS);

  // Searches wait for a pause in typing; clearing the box shows the full list at once.
  const text = query.trim();
  const searchText = useDebouncedValue(text, text ? searchDelayMs : 0);
  const feedQuery = useMemo<FeedQuery>(
    () => ({ q: searchText, type: filters.type, region: filters.region }),
    [searchText, filters],
  );

  // get() is render-safe (no requests); use() below starts the feeds.
  const browseFeed = stores.feeds.get(BROWSE_QUERY);
  const activeFeed = stores.feeds.get(feedQuery);
  useEffect(() => {
    stores.feeds.use(BROWSE_QUERY);
  }, [stores]);
  useEffect(() => {
    stores.feeds.use(feedQuery);
  }, [stores, feedQuery]);

  // Keep showing the previous results until the new query's first page is in.
  const active = useFeedSnapshot(activeFeed);
  const [shownFeed, setShownFeed] = useState(activeFeed);
  if (shownFeed !== activeFeed && active.status !== "loading") setShownFeed(activeFeed);
  const isUpdating = shownFeed !== activeFeed;
  const feed = isUpdating ? shownFeed : activeFeed;

  // Back online: retry what failed and refresh data that came from the offline cache.
  useEffect(() => {
    const recover = () => {
      stores.details.forgetFailures();
      const { status, error, stale } = feed.getSnapshot();
      if (status === "error" || error || stale) void feed.reload();
    };
    window.addEventListener("online", recover);
    return () => window.removeEventListener("online", recover);
  }, [feed, stores]);

  const findSummary = useCallback(
    (code: string) => stores.summaries.get(code.trim().toUpperCase()),
    [stores],
  );

  const value = useMemo<AirportsContextValue>(
    () => ({
      query,
      setQuery,
      filters,
      setFilters,
      browseFeed,
      feed,
      isUpdating,
      details: stores.details,
      findSummary,
      selectedCode,
      selectAirport,
    }),
    [query, filters, browseFeed, feed, isUpdating, stores, findSummary, selectedCode],
  );

  return <AirportsContext.Provider value={value}>{children}</AirportsContext.Provider>;
}

export function useAirports(): AirportsContextValue {
  const context = useContext(AirportsContext);
  if (!context) throw new Error("useAirports must be used within an AirportsProvider");
  return context;
}
