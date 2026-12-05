# State management with Zustand

The app's client state — the airport list, where it came from, load and refresh errors, the
selected airport and the search text — lives in one [Zustand](https://zustand.docs.pmnd.rs/)
store. This document explains how the store is built, how React reads it, and the rules to
follow when changing it.

| File                                          | Role                                                        |
| --------------------------------------------- | ----------------------------------------------------------- |
| `src/stores/airportsStore.ts`                 | The store: state, actions and selectors. No React imports.  |
| `src/context/AirportsProvider.tsx`            | Creates one store per app, runs its effects, exposes hooks. |
| `src/stores/__tests__/airportsStore.test.ts`  | Unit tests for the store, driven without React.             |
| `src/context/__tests__/AirportsProvider*.tsx` | Provider tests: loading, caching, re-renders, Strict Mode.  |

## Why Zustand

The full case, with measurements, alternatives and costs, is in
[why-zustand.md](why-zustand.md). In short:

Before this change, `AirportsProvider` kept everything in `useState`, combined it into one
`useMemo` object and passed it down through React context. That worked, but:

- **Every consumer re-rendered on every change.** A context value is all-or-nothing, so each
  keystroke in the search box (`query`) re-rendered the refresh bar and the connectivity
  banner, even though neither shows the query.
- **The loading logic was tied to a component.** The stale-while-revalidate flow lived inside
  a `useEffect`, driven by an `attempt` counter, so it could only be tested by rendering
  components.

Zustand fixes both with very little code (about 1 KB gzipped, no boilerplate):

- Components subscribe with a **selector** and re-render only when the selected value changes.
- The store is a **plain object with actions**, so the loading flow is ordinary functions
  that can be called and asserted on in unit tests.

Redux Toolkit would also work, but it adds slices, reducers and a provider for one store of
eight fields. Jotai suits many independent atoms; this state is one cohesive unit with
actions that update several fields at once, which is Zustand's sweet spot.

## Architecture

```
            ┌──────────────── src/stores/airportsStore.ts ────────────────┐
            │ createAirportsStore({ loader, cache })   (zustand/vanilla)  │
            │                                                             │
            │  state:   airports, dataSource, savedAt, error,             │
            │           refreshError, isFetching, selectedCode, query     │
            │  actions: load, reload, recover, cancel,                    │
            │           selectAirport, setQuery                           │
            │  selectors (outside the store): selectStatus,               │
            │           selectHasFailure                                  │
            └───────────────▲─────────────────────────────▲───────────────┘
                            │ getState().load/cancel/     │ useStore(store, selector)
                            │ recover                     │
          ┌─────────────────┴──────────┐    ┌─────────────┴──────────────────────────┐
          │ AirportsProvider           │    │ useAirportsStore(selector)             │
          │ - useState(() => create…)  │    │  AirportList, AirportDetailScreen,     │
          │ - useEffect: load on mount,│    │  ConnectivityBanner, RefreshIndicator  │
          │   cancel on unmount,       │    └────────────────────────────────────────┘
          │   "online" → recover       │
          │ - context carries the store│
          └────────────────────────────┘
```

### The store: a vanilla factory

```ts
// src/stores/airportsStore.ts
export function createAirportsStore({ loader = fetchAirports, cache }: AirportsStoreOptions) {
  let controller: AbortController | null = null; // in-flight request, not state
  return createStore<AirportsState>()((set, get) => ({
    ...initialAirportsData,
    load() {
      /* cache first, then network; see below */
    },
    reload() {
      set({ error: null, isFetching: true });
      get().load();
    },
    recover() {
      if (selectHasFailure(get()) && !get().isFetching) get().reload();
    },
    cancel() {
      controller?.abort();
      controller = null;
    },
    selectAirport: (selectedCode) => set({ selectedCode }),
    setQuery: (query) => set({ query }),
  }));
}
```

Two decisions here matter:

1. **`zustand/vanilla`'s `createStore`, not `create`.** `create` returns a hook bound to a
   module-level singleton. In the Next.js App Router, modules are shared across all requests
   on the server, so a singleton can leak one visitor's state into another visitor's server
   render. Zustand's own
   [Next.js guide](https://zustand.docs.pmnd.rs/guides/nextjs) recommends a store per request,
   created in a provider. A factory also lets each test build its own store with a fake
   loader and an in-memory cache.
2. **Dependencies are injected.** `loader` (defaults to `fetchAirports`, i.e.
   `GET /api/airports`) and `cache` (Cache Storage in the browser, memory elsewhere) are
   arguments, so the store never reaches for globals that tests would have to mock.

### What `load()` does

`load()` implements the same stale-while-revalidate flow the provider used to:

1. Abort the previous load, if any. Every callback checks its own `AbortSignal` before calling
   `set`, so **only the newest load can write to the store**.
2. Read the persistent cache. If nothing is on screen yet (`dataSource === null`), show the
   cached airports with `dataSource: "cache"`. A cached copy never overwrites newer data.
3. Call the loader. On success, replace the airports, set `dataSource: "network"`, clear both
   errors and save the result to the cache.
4. On failure, wait for step 2 to finish (so a fast failure still falls back to the cache),
   then either set `refreshError` (data is on screen: keep it, show the banner) or `error`
   (nothing to show: full error screen).

### Derived state lives in selectors

`status` (`"loading" | "success" | "error"`) is **not stored**; it is computed by
`selectStatus(state)`. Storing it would mean every action had to keep it in sync. Because the
selector returns a primitive string, a component using it re-renders only when the status
actually changes, not on every store update.

```ts
export function selectStatus(state: AirportsData): AirportsStatus {
  if (state.airports.length > 0 || state.dataSource) return "success";
  return state.error ? "error" : "loading";
}
```

## The provider

```tsx
// src/context/AirportsProvider.tsx
export function AirportsProvider({ children, loader, cache }: AirportsProviderProps) {
  const [store] = useState(() =>
    createAirportsStore({ loader, cache: cache ?? createDefaultStore() }),
  );

  useEffect(() => {
    const { load, cancel, recover } = store.getState();
    load();
    window.addEventListener("online", recover);
    return () => {
      window.removeEventListener("online", recover);
      cancel();
    };
  }, [store]);

  return <AirportsStoreContext.Provider value={store}>{children}</AirportsStoreContext.Provider>;
}
```

- **One store per mounted app.** The lazy `useState` initialiser runs once, so the store
  survives re-renders. The provider sits in the root layout, so it also survives navigation
  between `/` and `/airports/[code]`, which is how the search text and highlighted row are
  still there when you go back.
- **The context carries the store, not its state.** The store object never changes, so the
  context never triggers re-renders; all updates flow through Zustand subscriptions.
- **Side effects stay with the component tree.** Starting the first load, cancelling it on
  unmount and listening for `online` are lifecycle concerns, so they live in the provider's
  effect. The store only exposes the actions.
- **`recover` is safe to call at any time.** It reloads only when the last load or refresh
  failed and nothing is in flight, so the `online` listener can stay attached permanently.
  (Previously the listener was added and removed as failures came and went.)
- **Strict Mode.** In development React mounts, unmounts and remounts effects. The cleanup
  calls `cancel()`, which aborts the first load; the second `load()` then owns the store.
  A test (`lets only the latest load write to the store under Strict Mode`) pins this down.

## Reading state in components

```ts
useAirportsStore(selector); // subscribe to a slice; re-render when it changes
useAirportsStoreApi(); // the raw store, for getState() in event handlers
```

Both throw `useAirportsStore must be used within an AirportsProvider` outside the provider.

### Selector rules

Zustand compares a selector's result with `Object.is`. If it differs from the last render,
the component re-renders.

| Pattern                                | Use it for                 | Example                                 |
| -------------------------------------- | -------------------------- | --------------------------------------- |
| One field / primitive selector         | One value                  | `useAirportsStore((s) => s.isFetching)` |
| Shared derived selector                | Computed values            | `useAirportsStore(selectStatus)`        |
| `useShallow` around an object selector | Several fields in one call | see below                               |

```tsx
import { useShallow } from "zustand/react/shallow";

const { dataSource, savedAt, refreshError, isFetching, reload } = useAirportsStore(
  useShallow((s) => ({
    dataSource: s.dataSource,
    savedAt: s.savedAt,
    refreshError: s.refreshError,
    isFetching: s.isFetching,
    reload: s.reload,
  })),
);
```

**Never return a new object or array from a selector without `useShallow`.** A fresh object
is never `Object.is`-equal to the previous one, so the component would re-render on every
store update, and React's `useSyncExternalStore` warns about (and can loop on) snapshots that
change on every read. The same applies to `.filter()`/`.map()` in a selector: select the raw
array and derive with `useMemo` in the component, as `AirportList` does for search results.

Actions (`reload`, `setQuery`, …) are created once with the store, so selecting them is free:
their reference never changes.

### Who subscribes to what

| Component             | Selects                                                          | Re-renders when you type a search? |
| --------------------- | ---------------------------------------------------------------- | ---------------------------------- |
| `AirportList`         | `airports, error, selectedCode, query` + actions, `selectStatus` | Yes (it shows the query)           |
| `AirportDetailScreen` | `airports, error, selectedCode` + actions, `selectStatus`        | No                                 |
| `ConnectivityBanner`  | `dataSource, savedAt, refreshError, isFetching, reload`          | No                                 |
| `RefreshIndicator`    | `isFetching`, `selectStatus`                                     | No                                 |

The provider test `re-renders only the components whose selected slice changed` checks this
behaviour: changing `query` re-renders a component that selects `query` and leaves one that
selects `isFetching` alone.

## Server rendering and hydration

The provider is a client component, but it still renders on the server for the first HTML.
Zustand's `useStore` passes the store's **initial state** as the server snapshot to React's
`useSyncExternalStore`. So:

- The server always renders the initial state (`status: "loading"`, i.e. the loading screen).
- During hydration React also reads the initial state, even if the cache or network has
  already delivered data. The first client render therefore matches the server HTML, and the
  data appears in the next render. Data arriving mid-hydration can't cause a hydration error.
- Loading starts in `useEffect`, which never runs on the server, so the server never fetches
  or touches Cache Storage.

## Testing

**Store unit tests** (`src/stores/__tests__/airportsStore.test.ts`) create a store directly,
call actions, and assert with `getState()`. No rendering and no `act()` are needed:

```ts
const store = createAirportsStore({ loader: async () => airports, cache: memoryStore() });
store.getState().load();
await flush(); // let promise callbacks run
expect(store.getState()).toMatchObject({ airports, dataSource: "network" });
```

They cover cache-first start-up, network replacement, offline fallback, blocking errors,
races between loads (stale success and stale failure), `cancel`, the `recover` guards, and
subscriber notifications. The store and provider both have 100% coverage.

**Provider and component tests** render through `renderWithAirports` (`src/test/render.tsx`),
which wraps the UI in a fresh `AirportsProvider` per test, so tests never share a store. Pass
`loader` and `cache` to control the data:

```tsx
renderWithAirports(<ConnectivityBanner />, {
  cache: await seededStore(5), // in-memory cache, saved 5 minutes ago
  loader: () => Promise.reject(new AirportsError("server")),
});
```

## Changing the store

To add state or behaviour:

1. Add the field to `AirportsData` and `initialAirportsData`. The initial value is what the
   server renders, so it must not depend on the browser.
2. Add actions to `AirportsActions` and implement them inside `createStore`. Use
   `set(partial)` for plain updates and `set((state) => partial)` when the update depends on
   the current state. Zustand merges the partial one level deep.
3. If the value can be computed from existing state, write a selector (like
   `selectStatus`) instead of storing it.
4. Read it in components with a primitive selector, or `useShallow` for several fields.
5. Add store unit tests first; add a component test only for the rendering.

Keep non-renderable details (like the in-flight `AbortController`) in the factory's closure,
not in the state, so no component can subscribe to them.

## Migration summary

| Before                                              | After                                                     |
| --------------------------------------------------- | --------------------------------------------------------- |
| `useState` × 4 + `useMemo` context value            | One vanilla Zustand store                                 |
| `const { status, … } = useAirports()`               | `useAirportsStore(selector)` / `useShallow`               |
| `status` recomputed in the provider on every render | `selectStatus` selector                                   |
| `attempt` counter re-running an effect to retry     | `reload()` / `recover()` actions                          |
| `online` listener added only while failing          | Always attached; `recover()` decides                      |
| `<AirportsProvider store={…}>` (persistent cache)   | `<AirportsProvider cache={…}>`; "store" means Zustand now |
| Logic tested only by rendering components           | Store unit tests without React, plus provider tests       |
