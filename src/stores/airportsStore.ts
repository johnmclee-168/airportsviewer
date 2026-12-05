/**
 * airportsStore
 * The app's client state as a Zustand store: the airport list and where it came
 * from, load/refresh errors, the selected airport and the search text, plus the
 * actions that change them.
 *
 * It is a *vanilla* store (`zustand/vanilla`), so it has no React dependency and
 * can be created, driven and asserted on in plain unit tests. React reads it
 * through `useAirportsStore(selector)` (see AirportsProvider), which re-renders a
 * component only when the slice it selected changes.
 *
 * Why a factory instead of a module-level `create()` hook: in the Next.js App
 * Router, modules are shared by every request on the server, so a global store
 * could leak one visitor's state into another's render. AirportsProvider creates
 * one store per mounted app instead (Zustand's recommended Next.js setup), which
 * also lets tests inject a fake loader and an in-memory cache per test.
 *
 * Loading strategy (stale-while-revalidate with offline fallback), run by `load`:
 * 1. Airports saved in the persistent cache are shown immediately, unless data
 *    is already on screen.
 * 2. The loader (GET /api/airports) is always called; fresh data replaces the
 *    cached copy and is saved for next time.
 * 3. If the request fails but cached data is on screen, it stays there and
 *    `refreshError` explains why it may be out of date. Only when there is
 *    nothing to show does the store hold a blocking `error`.
 * 4. `recover` (called on the browser's "online" event) retries a failed load.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { AirportsStore as AirportsCache } from "@/lib/airports/cache";
import { AirportsError, fetchAirports, toAirportsError } from "@/lib/airports/client";
import type { Airport } from "@/lib/airports/types";

export type AirportsStatus = "loading" | "success" | "error";
export type AirportsDataSource = "network" | "cache";

/** Plain data held by the store. */
export interface AirportsData {
  airports: Airport[];
  /** Where the airports on screen came from. */
  dataSource: AirportsDataSource | null;
  /** When the airports on screen were fetched from the network (epoch ms). */
  savedAt: number | null;
  /** Set when there is no data to show at all. */
  error: AirportsError | null;
  /** Set when a refresh failed and cached airports are shown instead. */
  refreshError: AirportsError | null;
  /** True while a network request is in flight. */
  isFetching: boolean;
  /** Highlighted row in the list; kept so it survives a trip to the detail page. */
  selectedCode: string | null;
  /** Search text; kept so it survives a trip to the detail page. */
  query: string;
}

/** Actions. They live in the state too, and are stable for the store's lifetime. */
export interface AirportsActions {
  /** Start (or restart) loading: cached copy first, then the network. */
  load: () => void;
  /** User-initiated retry: clears the blocking error and loads again. */
  reload: () => void;
  /** Reload only if the last load or refresh failed and nothing is in flight. */
  recover: () => void;
  /** Abort the in-flight load and ignore anything it would still deliver. */
  cancel: () => void;
  selectAirport: (code: string | null) => void;
  setQuery: (query: string) => void;
}

export type AirportsState = AirportsData & AirportsActions;
export type AirportsStoreApi = StoreApi<AirportsState>;

export interface AirportsStoreOptions {
  /** Fetches the full airport list; aborting the signal must reject the promise. */
  loader?: (signal: AbortSignal) => Promise<Airport[]>;
  /** Persistent cache used for instant start-up and offline fallback. */
  cache: AirportsCache;
}

/**
 * Starting state. `isFetching` is true because the provider starts a load as soon
 * as it mounts. This is also what the server renders and what React hydrates
 * against (Zustand's `useStore` uses the store's initial state as the server
 * snapshot), so data that arrives during hydration can never cause a mismatch.
 */
export const initialAirportsData: AirportsData = {
  airports: [],
  dataSource: null,
  savedAt: null,
  error: null,
  refreshError: null,
  isFetching: true,
  selectedCode: null,
  query: "",
};

/**
 * Derived screen status. "success" as soon as anything (even a cached copy) can
 * be shown; "error" only when a load failed with nothing to fall back to.
 * Selectors return primitives, so components using them re-render only when the
 * status actually changes.
 */
export function selectStatus(state: AirportsData): AirportsStatus {
  if (state.airports.length > 0 || state.dataSource) return "success";
  return state.error ? "error" : "loading";
}

/** True when the last load or refresh failed (with or without data on screen). */
export function selectHasFailure(state: AirportsData): boolean {
  return Boolean(state.error || state.refreshError);
}

export function createAirportsStore({
  loader = fetchAirports,
  cache,
}: AirportsStoreOptions): AirportsStoreApi {
  // The in-flight request. Kept outside the state: it is an implementation
  // detail no component should render or subscribe to.
  let controller: AbortController | null = null;

  return createStore<AirportsState>()((set, get) => ({
    ...initialAirportsData,

    load() {
      // Only the newest load may write to the store; older ones are aborted, and
      // every callback below checks its own signal before calling `set`.
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const { signal } = current;
      set({ isFetching: true });

      // 1. Show the cached copy straight away, but never over data already shown
      //    (e.g. a reload after a successful load keeps the fresher network copy).
      const cached = cache.read().then((entry) => {
        if (!entry || signal.aborted) return;
        set((state) =>
          state.dataSource === null
            ? { airports: entry.airports, dataSource: "cache", savedAt: entry.savedAt }
            : {},
        );
      });

      // 2. Always ask the network; success replaces whatever is on screen.
      loader(signal)
        .then((airports) => {
          if (signal.aborted) return;
          const savedAt = Date.now();
          set({
            airports,
            dataSource: "network",
            savedAt,
            error: null,
            refreshError: null,
            isFetching: false,
          });
          void cache.write(airports, savedAt);
        })
        .catch(async (err: unknown) => {
          if (signal.aborted) return;
          const error = toAirportsError(err);
          // 3. Let a cache hit land first, so a fast failure still falls back to it.
          await cached;
          if (signal.aborted) return;
          set((state) =>
            state.airports.length > 0
              ? { error: null, refreshError: error, isFetching: false }
              : { error, refreshError: null, isFetching: false },
          );
        });
    },

    reload() {
      // Clearing `error` flips the status back to "loading" when nothing is
      // shown; when data is shown it stays on screen under the refresh bar.
      set({ error: null, isFetching: true });
      get().load();
    },

    recover() {
      const state = get();
      if (selectHasFailure(state) && !state.isFetching) get().reload();
    },

    cancel() {
      controller?.abort();
      controller = null;
    },

    selectAirport: (selectedCode) => set({ selectedCode }),
    setQuery: (query) => set({ query }),
  }));
}
