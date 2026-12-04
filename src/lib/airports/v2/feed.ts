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

export class AirportFeed {
  private snapshot: FeedSnapshot = INITIAL_FEED_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  /** In-flight and completed page requests of the current generation, by page number. */
  private requests = new Map<number, Promise<Fetched<AirportPageBody>>>();
  private controller = new AbortController();
  private loading: Promise<void> | null = null;
  /** Bumped by reload()/dispose(), so late results of older requests are ignored. */
  private generation = 0;
  private pagesLoaded = 0;
  private codes = new Set<string>();
  private disposed = false;

  constructor(
    private readonly loader: PageLoader,
    private readonly options: AirportFeedOptions = {},
  ) {}

  // Arrow properties: stable identities for useSyncExternalStore.
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): FeedSnapshot => this.snapshot;

  /** Loads the first page unless it is already loaded or loading. */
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
    if (this.loading) return this.loading;
    if (this.snapshot.status === "error") return this.reload();
    if (this.pagesLoaded > 0 && !this.snapshot.hasMore) return Promise.resolve();

    const page = this.pagesLoaded + 1;
    const generation = this.generation;
    this.update({ pending: page === 1 ? "first" : "more", error: null });
    return this.track(
      generation,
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
    this.restartRequests();
    const generation = this.generation;
    const pages = Math.max(1, this.pagesLoaded);
    const hasItems = this.snapshot.items.length > 0;
    this.update({
      status: hasItems ? "ready" : "loading",
      pending: hasItems ? "refresh" : "first",
      error: null,
    });
    const requests = Array.from({ length: pages }, (_, i) => this.request(i + 1));
    return this.track(
      generation,
      Promise.all(requests).then(
        (results) => this.isCurrent(generation) && this.replace(results),
        (error: unknown) => this.isCurrent(generation) && this.fail(error),
      ),
    );
  }

  /** Cancels in-flight requests and stops notifying listeners. */
  dispose(): void {
    this.disposed = true;
    this.restartRequests();
    this.listeners.clear();
  }

  private restartRequests(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.requests = new Map();
    this.loading = null;
    this.generation += 1;
  }

  private isCurrent(generation: number): boolean {
    return generation === this.generation && !this.disposed;
  }

  /** Remembers the foreground operation until it settles (unless superseded). */
  private track(generation: number, operation: Promise<unknown>): Promise<void> {
    const loading = operation.then(() => {
      if (this.generation === generation) this.loading = null;
    });
    this.loading = loading;
    return loading;
  }

  /** Returns the request for `page`, starting it if needed. Failed requests are forgotten. */
  private request(page: number): Promise<Fetched<AirportPageBody>> {
    let request = this.requests.get(page);
    if (!request) {
      const requests = this.requests;
      request = this.loader(page, this.controller.signal);
      requests.set(page, request);
      request.catch(() => {
        if (requests.get(page) === request) requests.delete(page);
      });
    }
    return request;
  }

  /** Background fetch of a page the user has not reached yet; errors surface on loadMore(). */
  private readAhead(page: number): void {
    if (this.options.readAhead === false) return;
    this.request(page).catch(() => undefined);
  }

  private append(result: Fetched<AirportPageBody>): void {
    const fresh = result.value.airports.filter((airport) => !this.codes.has(airport.code));
    for (const airport of fresh) this.codes.add(airport.code);
    this.pagesLoaded = result.value.pagination.page;
    this.show(fresh, [...this.snapshot.items, ...fresh], result, {
      stale: mergeStale(this.snapshot.stale, result),
      loadedAt: Math.min(this.snapshot.loadedAt ?? result.savedAt, result.savedAt),
    });
  }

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
      hasMore: pagination.hasNextPage,
      pending: null,
      error: null,
      ...age,
    });
    if (fresh.length) this.options.onItems?.(fresh);
    if (pagination.hasNextPage) this.readAhead(pagination.page + 1);
  }

  /** Our own aborts never get here: they come with a new generation, filtered by isCurrent(). */
  private fail(error: unknown): void {
    const failure = toAirportsError(error);
    const hasItems = this.snapshot.items.length > 0;
    this.update({ status: hasItems ? "ready" : "error", pending: null, error: failure });
  }

  private update(patch: Partial<FeedSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}

/**
 * Keeps one feed per query key, most recently used first. Feeds beyond
 * `capacity` are disposed, except pinned ones (the full list), so memory stays
 * bounded however many searches are typed.
 */
export class FeedRegistry<Q> {
  private readonly feeds = new Map<string, AirportFeed>();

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
    this.feeds.delete(key);
    this.feeds.set(key, feed);
    void feed.start();
    this.evict();
    return feed;
  }

  get size(): number {
    return this.feeds.size;
  }

  private evict(): void {
    const { capacity = 12, pinned = () => false } = this.options;
    for (const [key, feed] of this.feeds) {
      if (this.feeds.size <= capacity) break;
      if (pinned(key)) continue;
      feed.dispose();
      this.feeds.delete(key);
    }
  }
}
