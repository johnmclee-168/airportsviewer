# Why Zustand: the problem and the advantages

This note explains what was wrong with how the app managed client state before, what
[Zustand](https://zustand.docs.pmnd.rs/) is, and what it gained us. For how the store is built
and how to change it, see [state-management-zustand.md](state-management-zustand.md).

## The state in question

Both pages (the airport list and the airport detail page) share one piece of client state:

- the ~7,200 airports and where they came from (network or offline cache), with a timestamp;
- whether a request is in flight, and the last load or refresh error;
- the airport the user last tapped (highlighted in the list);
- the search text (kept when the user goes to a detail page and back).

Four components read it: `AirportList`, `AirportDetailScreen`, `ConnectivityBanner` and
`RefreshIndicator`. It also carries a small amount of async logic: show the cached copy
first, fetch a fresh copy, fall back to the cache on failure, and retry when the browser
comes back online.

## The problem: one React context holding everything

Before Zustand (see `main`), `AirportsProvider` held this state in four `useState` hooks,
ran the loading flow in a `useEffect`, and passed everything down as **one context value**
built with `useMemo`. That is the standard React approach and it worked, but it had five
weaknesses that grow with the app.

### 1. Every change re-rendered every consumer

A React context has no notion of "the part of the value I use". When any field changes, the
provider creates a new value object and **every component that calls `useContext` re-renders**,
whether or not it uses the field that changed.

The search text lived in that context, so each keystroke re-rendered the connectivity banner
and the refresh bar, even though neither shows the search text. Measured by counting component
renders while typing "sydney" into the search box (Jest, same fixtures on both branches):

| Component            | Re-renders while typing 6 characters | Context (`main`) | Zustand |
| -------------------- | ------------------------------------ | ---------------: | ------: |
| `ConnectivityBanner` | doesn't show the search text         |                6 |   **0** |

(`AirportList` re-renders on each keystroke on both branches, as it should: it shows the
search text and the filtered results. `RefreshIndicator` read the same context, so it was
re-rendered the same way.)

To be fair about the size of this: the banner usually renders nothing, so each wasted render is
cheap today. The problem is structural. Every new consumer of the context (a header badge, a
favourites count, a map) would also re-render on every keystroke and on every refresh. The
usual workarounds (splitting into several contexts, or wrapping consumers in `memo` and
passing props) add code and ordering rules of their own.

### 2. The loading logic could only run inside a component

The stale-while-revalidate flow lived in a `useEffect` and was driven by React mechanics rather
than by named operations:

- **Retrying** meant incrementing an `attempt` counter so the effect would run again.
- **The loader** was kept in a `useRef` so the effect would not re-run when the prop changed.
- **Cancelling** an old request relied on the effect's cleanup function running at the right
  moment.

None of this could be called directly. Testing "a slow first request must not overwrite a
newer one" or "a fast failure must still fall back to the cache" meant rendering a component,
waiting for effects and inspecting the output.

### 3. Re-render plumbing had to be maintained by hand

The context value was rebuilt with `useMemo` and a dependency list
(`[status, data, reload, selectedCode, query]`). Adding a field meant updating the interface,
the state, the memo body and the dependency list. Forgetting the dependency list gives stale
values; leaving out the `useMemo` re-renders every consumer on every provider render. The
derived `status` was also recomputed in the provider on every render.

### 4. Event wiring followed the state, not the intent

The "retry when the browser comes back online" listener was added and removed by an effect
that watched a `hasFailure` flag. Because that flag stayed true during a manual retry, an
`online` event arriving mid-retry restarted the request: a wasted request and a cancelled
one.

### 5. No way to read the state outside React rendering

Anything outside the component tree (an event handler that needs the latest value without
re-rendering, a service-worker message, a debugging console) had no access to the state
except through a component.

## What Zustand is

Zustand is a small state library for React (about 1 KB gzipped for the parts this app uses).
A store is a plain JavaScript object holding state **and the functions that change it**.
Components subscribe through a hook with a **selector**:

```ts
const isFetching = useAirportsStore((state) => state.isFetching);
```

Under the hood it uses React's own `useSyncExternalStore`. After each change, Zustand runs
every subscribed selector and re-renders **only** the components whose selected value
changed.

## The advantages, in this codebase

### Components re-render only for what they use

Each component selects its own slice. `ConnectivityBanner` selects the connectivity fields
and nothing else, so typing a search no longer touches it (the table above). A test pins this
down: `re-renders only the components whose selected slice changed` in
`src/context/__tests__/AirportsProvider.test.tsx`. New consumers get the same behaviour for
free, with no context splitting or `memo` needed.

### The logic is plain functions, tested without React

The loading flow is now a set of named actions on the store: `load`, `reload`, `recover`,
`cancel`. They are ordinary functions:

```ts
const store = createAirportsStore({ loader: async () => airports, cache: memoryStore() });
store.getState().load();
await flush();
expect(store.getState().dataSource).toBe("network");
```

`src/stores/__tests__/airportsStore.test.ts` has 21 such tests: cache-first start-up, network
replacement, offline fallback, blocking errors, a stale success and a stale failure losing to
a newer load, cancelling, and the `recover` guards. None of them render anything. Store and
provider are both at 100% test coverage.

### Intent is explicit, and two edge cases got fixed on the way

- **Retry** is `reload()`, not a counter. **Cancel** is `cancel()`, not "whatever the effect
  cleanup does".
- **Only the newest load can write to the store.** `load()` aborts the previous request and
  every callback checks its own abort signal before calling `set`.
- **`recover()` decides for itself** whether to retry: only after a failure and only when
  nothing is in flight. The `online` listener can stay attached permanently, and an `online`
  event during a retry no longer restarts it (weakness 4).

### Less hand-written plumbing

No `useMemo`, no dependency lists, no context value object. Adding a field means adding it
to the state type and its initial value; components that don't select it are unaffected.
Derived values such as `status` are **selectors** (`selectStatus`) that return a primitive,
so they cause a re-render only when the status actually changes.

### Readable from anywhere

`store.getState()` returns the current state synchronously and `store.subscribe()` listens to
changes, without React. The provider uses this for its effects, and `useAirportsStoreApi()`
exposes it to components that need the latest value inside an event handler.

### Safe with server rendering and hydration

Zustand's hook passes the store's **initial state** as the server snapshot to React. The server
always renders the starting state, and so does the first client render during hydration, even
if data has already arrived. The two always match, so data that lands mid-hydration can't
cause a hydration error. The store is created **per app instance** (`zustand/vanilla`
inside a provider), not as a module-level singleton, so on the server one visitor's state can
never leak into another visitor's render.

### Small and unopinionated

About 1 KB gzipped, no reducers, no action types, no boilerplate. The store and its 6 actions
fit in one ~190-line file, most of it comments.

## Why not something else

| Option                         | Why not here                                                                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep React context             | The five weaknesses above. Splitting into several contexts would fix the re-renders but not the testability, and adds providers.                |
| Redux Toolkit                  | Solves the same problems, but slices, reducers, thunks and a provider are heavy for one store of eight fields. A good fit for much larger apps. |
| Jotai                          | Built around many small independent atoms. This state is one unit whose actions update several fields at once.                                  |
| TanStack Query                 | Excellent for server data (caching, retries), but the offline Cache Storage fallback and UI state (selection, search) would still need a store. |
| `useSyncExternalStore` by hand | What Zustand does internally, minus selectors, shallow comparison and the tested edge cases.                                                    |

## The costs

Zustand is not free; these are the trade-offs accepted:

- **A dependency** (`zustand@5.1.0`, pinned), though a very small and widely used one.
- **Selector discipline.** A selector that returns a new object or array on every call
  re-renders on every change, and can make React loop. Several fields must go through
  `useShallow`; derived lists (like filtered search results) belong in `useMemo` in the
  component. The rules are in
  [state-management-zustand.md](state-management-zustand.md#selector-rules).
- **A provider is still needed.** To keep one store per app instance in Next.js, the store
  travels through context. The context carries the store object, which never changes, so it
  causes no re-renders, but it is one more layer than a global store.
- **For an app this size the performance gain is modest.** The bigger wins are testability,
  clearer intent and a structure that keeps re-renders contained as features are added.
