/**
 * AirportFeed: the pages of one list query (the whole list, or one search),
 * loaded on demand as the user scrolls. Plain TypeScript with a
 * subscribe/getSnapshot pair, so React reads it with useSyncExternalStore and
 * tests drive it without rendering anything.
 *
 * What makes scrolling fast:
 * - Read-ahead: as soon as page N is shown, page N+1 is requested in the
 *   background. When the user nears the end of the list, loadMore() usually
 *   finds that page already downloaded and appends it at once.
 * - De-duplication: each page is requested once; repeated loadMore() calls
 *   while a page is loading share the same request.
 * - Snapshots are immutable and only replaced on change, so React re-renders
 *   only when something visible changed.
 *
 * Failures never throw out of the feed; they land in the snapshot:
 * - first page fails with nothing to show: status "error" (full error state);
 * - a later page fails: items stay, `error` is set, loadMore() retries it;
 * - a page served from the offline cache: `stale` says how old it is.
 *
 * FeedRegistry keeps recently used feeds (one per query), so clearing a search
 * or coming back from a detail page shows the list instantly where it was.
 */
import { AirportsError, toAirportsError } from "../client";
import type { Fetched } from "./client";
import type { AirportPageBody, AirportSummary } from "./types";

/** Loads one page (1-based). Should reject with AbortError when `signal` aborts. */
export type PageLoader = (page: number, signal: AbortSignal) => Promise<Fetched<AirportPageBody>>;

export type FeedStatus = "loading" | "ready" | "error";

/** What is being fetched in the foreground right now. */
export type FeedPending = "first" | "more" | "refresh" | null;

export interface FeedSnapshot {
  items: readonly AirportSummary[];
  /** Total matching airports, once the first page has arrived. */
  totalItems: number | null;
  status: FeedStatus;
  hasMore: boolean;
  pending: FeedPending;
  /** The last failure that produced no data. With status "ready", items are still shown. */
  error: AirportsError | null;
  /** Set when some shown pages came from the offline cache: the oldest save time and why. */
  stale: { savedAt: number; reason: AirportsError | null } | null;
  /** When the oldest shown page was fetched from the network (epoch ms); null before any. */
  loadedAt: number | null;
}

export interface AirportFeedOptions {
  /** Prefetch the next page after each page arrives (default true). */
  readAhead?: boolean;
  /** Called with the new airports of each page, e.g. to index summaries by code. */
  onItems?: (items: readonly AirportSummary[]) => void;
}

/**
 * Snapshot of a feed before anything has loaded. It is also what the server
 * renders (the server never loads pages), so React hydrates against it.
 */
export const INITIAL_FEED_SNAPSHOT: FeedSnapshot = {
  items: [],
  totalItems: null,
  status: "loading",
  hasMore: true,
  pending: null,
  error: null,
  stale: null,
  loadedAt: null,
};

/** Merges the stale markers of two page results, keeping the oldest save time. */
function mergeStale(
  current: FeedSnapshot["stale"],
  result: Fetched<AirportPageBody>,
): FeedSnapshot["stale"] {
  if (!result.fromCache) return current;
  if (!current || result.savedAt < current.savedAt) {
    return { savedAt: result.savedAt, reason: result.error };
  }
  return current;
}

/**
 * The pages of one list query, loaded on demand.
 *
 * Pagination mechanism, in short:
 *
 *   loadMore()            page N+1 = pagesLoaded + 1
 *     └ request(N+1)      reuse the read-ahead promise if there is one, else fetch
 *         └ append()      add the page's new airports to `items`, bump pagesLoaded
 *             └ show()    publish a new snapshot, then readAhead(N+2)
 *
 * So at any moment at most one page is "in the background": the one after the
 * last page shown. The UI calls loadMore() when the user scrolls near the end;
 * by then that page has usually arrived and is appended without waiting.
 */
export class AirportFeed {
  /** The current immutable snapshot; replaced (never mutated) on every change. */
  private snapshot: FeedSnapshot = INITIAL_FEED_SNAPSHOT;
  /** Subscribers (React components via useSyncExternalStore). */
  private readonly listeners = new Set<() => void>();
  /**
   * Page requests of the current generation, keyed by page number. Holds both
   * the page being shown next and the read-ahead page, so a page is never
   * requested twice; a failed request removes itself so it can be retried.
   */
  private requests = new Map<number, Promise<Fetched<AirportPageBody>>>();
  /** Aborts every request of the current generation (reload/dispose). */
  private controller = new AbortController();
  /** The foreground operation in progress (loadMore or reload), shared by callers. */
  private loading: Promise<void> | null = null;
  /** Bumped by reload()/dispose(), so late results of older requests are ignored. */
  private generation = 0;
  /** How many pages are on screen; the next page to show is pagesLoaded + 1. */
  private pagesLoaded = 0;
  /** Codes already shown, to drop duplicates if pages ever overlap. */
  private codes = new Set<string>();
  private disposed = false;

  /**
   * @param loader  Fetches one page (1-based) for this feed's query.
   * @param options Read-ahead switch and an onItems hook for new airports.
   */
  constructor(
    private readonly loader: PageLoader,
    private readonly options: AirportFeedOptions = {},
  ) {}

  /**
   * Registers a change listener and returns its unsubscribe function.
   * An arrow property, so its identity is stable for useSyncExternalStore.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The current snapshot. Returns the same object until something changes. */
  getSnapshot = (): FeedSnapshot => this.snapshot;

  /**
   * Loads the first page unless it is already loaded or loading. Idempotent, so
   * the registry can call it every time a query is used. A feed whose first
   * page failed is left alone: the user retries explicitly (loadMore/reload).
   */
  start(): Promise<void> {
    if (this.pagesLoaded > 0 || this.snapshot.status === "error") {
      return this.loading ?? Promise.resolve();
    }
    return this.loadMore();
  }

  /**
   * Shows the next page: instantly if read-ahead already fetched it, otherwise
   * once it arrives. Concurrent calls share one request. After a first-page
   * failure it retries from scratch (like reload()).
   */
  loadMore(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    // A page is already on its way: every caller waits for the same one.
    if (this.loading) return this.loading;
    // Nothing on screen because page 1 failed: start over.
    if (this.snapshot.status === "error") return this.reload();
    // The last page is shown; the API said there is no next page.
    if (this.pagesLoaded > 0 && !this.snapshot.hasMore) return Promise.resolve();

    const page = this.pagesLoaded + 1;
    // Captured so a reload() during this request makes its result stale.
    const generation = this.generation;
    // "first" shows the loading screen; "more" shows the spinner at the end of the list.
    this.update({ pending: page === 1 ? "first" : "more", error: null });
    return this.track(
      generation,
      // request() returns the read-ahead promise if page N+1 was prefetched,
      // which is usually already resolved, so append() runs on the next tick.
      this.request(page).then(
        (result) => this.isCurrent(generation) && this.append(result),
        (error: unknown) => this.isCurrent(generation) && this.fail(error),
      ),
    );
  }

  /**
   * Re-fetches every loaded page (at least the first) in parallel and swaps them
   * in together, so the list refreshes without jumping. Items stay on screen
   * meanwhile; if the refresh fails they stay, with `error` set.
   */
  reload(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    // Cancel whatever is in flight (including read-ahead) and start a new generation.
    this.restartRequests();
    const generation = this.generation;
    // Refresh as many pages as the user has scrolled through, so the list keeps its length.
    const pages = Math.max(1, this.pagesLoaded);
    const hasItems = this.snapshot.items.length > 0;
    // With items on screen this is a background "refresh" (thin progress bar);
    // with nothing on screen it is a fresh "first" load (loading screen).
    this.update({
      status: hasItems ? "ready" : "loading",
      pending: hasItems ? "refresh" : "first",
      error: null,
    });
    const requests = Array.from({ length: pages }, (_, i) => this.request(i + 1));
    return this.track(
      generation,
      // All or nothing: a partly refreshed list would mix old and new pages.
      Promise.all(requests).then(
        (results) => this.isCurrent(generation) && this.replace(results),
        (error: unknown) => this.isCurrent(generation) && this.fail(error),
      ),
    );
  }

  /** Cancels in-flight requests and stops notifying listeners (the registry evicted it). */
  dispose(): void {
    this.disposed = true;
    this.restartRequests();
    this.listeners.clear();
  }

  /** Aborts every request, forgets them, and starts a new generation. */
  private restartRequests(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.requests = new Map();
    this.loading = null;
    this.generation += 1;
  }

  /** True if a result belongs to the latest generation (not superseded or disposed). */
  private isCurrent(generation: number): boolean {
    return generation === this.generation && !this.disposed;
  }

  /** Remembers the foreground operation until it settles (unless superseded). */
  private track(generation: number, operation: Promise<unknown>): Promise<void> {
    const loading = operation.then(() => {
      // A reload() may have replaced this operation; don't clear the newer one.
      if (this.generation === generation) this.loading = null;
    });
    this.loading = loading;
    return loading;
  }

  /** Returns the request for `page`, starting it if needed. Failed requests are forgotten. */
  private request(page: number): Promise<Fetched<AirportPageBody>> {
    let request = this.requests.get(page);
    if (!request) {
      // Keep a reference to this generation's map: after a reload the cleanup
      // below must not touch the new map.
      const requests = this.requests;
      request = this.loader(page, this.controller.signal);
      requests.set(page, request);
      // Drop a failed request so the next loadMore()/readAhead() tries again.
      // (The catch also marks the rejection as handled.)
      request.catch(() => {
        if (requests.get(page) === request) requests.delete(page);
      });
    }
    return request;
  }

  /** Background fetch of a page the user has not reached yet; errors surface on loadMore(). */
  private readAhead(page: number): void {
    if (this.options.readAhead === false) return;
    // Fire and forget: the promise waits in `requests` until loadMore() asks for it.
    this.request(page).catch(() => undefined);
  }

  /** Adds the next page to the end of the list. */
  private append(result: Fetched<AirportPageBody>): void {
    // Page-number paging can overlap if the data changes between requests.
    const fresh = result.value.airports.filter((airport) => !this.codes.has(airport.code));
    for (const airport of fresh) this.codes.add(airport.code);
    this.pagesLoaded = result.value.pagination.page;
    this.show(fresh, [...this.snapshot.items, ...fresh], result, {
      // A page from the offline cache marks the list stale (oldest save time wins).
      stale: mergeStale(this.snapshot.stale, result),
      // The age of the list is the age of its oldest page.
      loadedAt: Math.min(this.snapshot.loadedAt ?? result.savedAt, result.savedAt),
    });
  }

  /** Replaces the whole list with the pages fetched by reload(), in page order. */
  private replace(results: Fetched<AirportPageBody>[]): void {
    this.codes = new Set();
    const items: AirportSummary[] = [];
    let stale: FeedSnapshot["stale"] = null;
    for (const result of results) {
      for (const airport of result.value.airports) {
        if (this.codes.has(airport.code)) continue;
        this.codes.add(airport.code);
        items.push(airport);
      }
      stale = mergeStale(stale, result);
    }
    this.pagesLoaded = results.length;
    const loadedAt = Math.min(...results.map((result) => result.savedAt));
    this.show(items, items, results[results.length - 1], { stale, loadedAt });
  }

  /** Publishes loaded items; `last` is the most recent page, which decides hasMore. */
  private show(
    fresh: readonly AirportSummary[],
    items: readonly AirportSummary[],
    last: Fetched<AirportPageBody>,
    age: Pick<FeedSnapshot, "stale" | "loadedAt">,
  ): void {
    const { pagination } = last.value;
    this.update({
      items,
      totalItems: pagination.totalItems,
      status: "ready",
      // The server says whether there is another page; we never guess from counts.
      hasMore: pagination.hasNextPage,
      pending: null,
      error: null,
      ...age,
    });
    // Let the provider index the new summaries (for instant detail headers).
    if (fresh.length) this.options.onItems?.(fresh);
    // Start downloading the page after this one while the user reads this one.
    if (pagination.hasNextPage) this.readAhead(pagination.page + 1);
  }

  /**
   * Records a failed page. With nothing on screen the feed goes to "error" (full
   * error state); otherwise the items stay and `error` drives an inline retry.
   * Our own aborts never get here: they come with a new generation, filtered by
   * isCurrent().
   */
  private fail(error: unknown): void {
    const failure = toAirportsError(error);
    const hasItems = this.snapshot.items.length > 0;
    this.update({ status: hasItems ? "ready" : "error", pending: null, error: failure });
  }

  /** Replaces the snapshot with a patched copy and notifies every listener. */
  private update(patch: Partial<FeedSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}

/**
 * Keeps one feed per query key, most recently used first. Feeds beyond
 * `capacity` are disposed, except pinned ones (the full list), so memory stays
 * bounded however many searches are typed.
 *
 * The Map's insertion order is the recency order: use() deletes and re-inserts
 * a key to move it to the end, so the first entries are the least recently used.
 */
export class FeedRegistry<Q> {
  private readonly feeds = new Map<string, AirportFeed>();

  /**
   * @param keyOf   Maps a query to a stable key (equivalent queries share a feed).
   * @param create  Builds a new, not yet started feed for a query.
   * @param options capacity (default 12) and which keys are never evicted.
   */
  constructor(
    private readonly keyOf: (query: Q) => string,
    private readonly create: (query: Q) => AirportFeed,
    private readonly options: { capacity?: number; pinned?: (key: string) => boolean } = {},
  ) {}

  /**
   * The feed for `query`, created (not started) if needed. Safe to call during
   * render: it never starts requests or evicts other feeds.
   */
  get(query: Q): AirportFeed {
    const key = this.keyOf(query);
    let feed = this.feeds.get(key);
    if (!feed) {
      feed = this.create(query);
      this.feeds.set(key, feed);
    }
    return feed;
  }

  /** Marks `query` as just used, starts its feed and evicts the least recently used extras. */
  use(query: Q): AirportFeed {
    const key = this.keyOf(query);
    const feed = this.get(query);
    // Move to the end of the Map: most recently used.
    this.feeds.delete(key);
    this.feeds.set(key, feed);
    // No-op if its first page is already loaded or loading.
    void feed.start();
    this.evict();
    return feed;
  }

  /** Number of feeds currently kept. */
  get size(): number {
    return this.feeds.size;
  }

  /** Disposes the oldest unpinned feeds until at most `capacity` remain. */
  private evict(): void {
    const { capacity = 12, pinned = () => false } = this.options;
    // Oldest first; deleting while iterating a Map is safe in JavaScript.
    for (const [key, feed] of this.feeds) {
      if (this.feeds.size <= capacity) break;
      if (pinned(key)) continue;
      feed.dispose();
      this.feeds.delete(key);
    }
  }
}
