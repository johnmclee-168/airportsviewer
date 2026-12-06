# Front end: paginated list, infinite scroll and details

The UI now loads the list from the paginated v2 API. Some things look different on screen:

- the filters under the search box;
- a spinner at the end of the list while a page loads;
- the detail header appearing instantly.

Most of the change is in how data arrives. This page explains the moving parts in the order a
user meets them.

## Modules

| Module                                        | Role                                                                                   |
| --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `src/lib/airports/client.ts`                  | `requestJson()`: fetch with timeout, offline check, typed `AirportsError`, console log |
| `src/lib/airports/v2/client.ts`               | `fetchPage()`, `fetchDetail()`, URL builders, network-first offline fallback           |
| `src/lib/airports/v2/responseCache.ts`        | Per-URL Cache Storage cache of list pages and details                                  |
| `src/lib/airports/v2/feed.ts`                 | `AirportFeed` (pages of one query) and `FeedRegistry` (one feed per query)             |
| `src/lib/airports/v2/details.ts`              | `AirportDetails`: one airport at a time, de-duplicated, prefetchable                   |
| `src/hooks/useAirportFeed.ts`                 | `useFeedSnapshot()` and `useAirportDetail()` (useSyncExternalStore)                    |
| `src/hooks/useDebouncedValue.ts`              | Debounce for the search box                                                            |
| `src/context/AirportsProvider.tsx`            | Owns the stores, search text, filters and selection; picks the feed to show            |
| `src/components/AirportList.tsx`              | Infinite scroll, search, filters, counts, empty and error states                       |
| `src/components/AirportListItem.tsx`          | One row; prefetches details on hover, focus or press                                   |
| `src/components/AirportFilters.tsx`           | Type chips and region picker                                                           |
| `src/components/AirportDetailScreen.tsx`      | Detail page states: loaded, loading, failed, not found                                 |
| `src/components/AirportDetailPlaceholder.tsx` | Summary header with skeleton cards or an inline retry                                  |

The stores in `src/lib/airports/v2/` are plain TypeScript classes. Each has a
`subscribe`/`getSnapshot` pair and doesn't depend on React. React reads them through
`useSyncExternalStore`. Tests drive them directly, without rendering anything.

## 1. First paint

1. The root layout calls React's `preload()` for `/api/v2/airports?page=1&pageSize=50`. The
   browser starts that request while it is still downloading the JavaScript.
2. `AirportsProvider` mounts and starts the full list's feed (`FeedRegistry.use(BROWSE_QUERY)`).
   Its `fetch()` of the same URL picks up the preloaded response; the e2e test checks that
   page 1 is requested only once.
3. The loading screen shows until page 1 arrives: 50 airports, about 1.1 KB gzipped. Then the
   list renders with the total from `pagination.totalItems` ("7,189 airports").

**Hydration.** The server never loads airports, so the HTML always contains the loading
screen. On the client, page 1 often arrives before the page has finished hydrating: the
provider in the layout hydrates and starts fetching first, and the page segment hydrates
later. The first client render must still match the server HTML, so:

- `useFeedSnapshot` and `useAirportDetail` pass a server snapshot (`INITIAL_FEED_SNAPSHOT`,
  and `undefined` for details) to `useSyncExternalStore`;
- `AirportDetailScreen` reads list summaries only after `useHydrated()` turns true.

React renders that empty state for hydration, then re-renders with the loaded data straight
away, so nothing visibly waits.

## 2. Scrolling: read-ahead plus a sentinel

`AirportFeed` keeps the pages of one query.

- **Read-ahead.** As soon as page N is on screen, page N+1 is requested in the background
  without being shown. When the user nears the end, `loadMore()` finds it already downloaded
  and appends it in the same tick.
- **One request per page.** Requests are stored per page number, so concurrent calls share
  one request. A request that fails is forgotten, so a retry fetches it again.
- **Snapshots.** Each change replaces the snapshot object (`items`, `totalItems`, `status`,
  `hasMore`, `pending`, `error`, `stale`, `loadedAt`). React re-renders only when something
  changed.
- **No duplicates.** Codes already shown are skipped if pages ever overlap.

`AirportList` puts a sentinel element below the last row and watches it with an
`IntersectionObserver`. Its `rootMargin` (`PREFETCH_MARGIN`) reaches 1500 px, about two
phone screens, below the viewport. When the sentinel enters that margin, the next page is
appended, usually from the read-ahead. The observer is recreated after every page; a fresh
observer reports straight away if the sentinel is still near, so a tall desktop window keeps
filling until it is covered.

```
viewport ┌──────────────┐
         │ rows 1..14   │
         └──────────────┘
           rows 15..50
         ┌──────────────┐ ◀─ sentinel enters the 1500px margin → loadMore()
 margin  │ (page 2 was  │     page 2 is already downloaded → appended at once
         │  read ahead) │     page 3 starts downloading in the background
         └──────────────┘
```

Other states at the end of the list:

- **Loading:** if a page isn't ready yet (a very fast scroll or a slow network), the sentinel
  shows "Loading more airports…".
- **Failure:** "Couldn't load more airports. Try again" appears in place, and every row loaded
  so far stays. The observer is switched off while a page has failed, so a broken network
  can't cause a retry loop.
- **Fallback:** a "Show more (N remaining)" button covers browsers without
  IntersectionObserver and keyboard users.
- **The end:** "That's all N airports."

Rendering stays cheap however far you scroll:

- rows are memoised, so appending a page renders only the new rows;
- rows use `content-visibility: auto` with an intrinsic height, so the browser skips layout
  and paint for rows far off screen;
- the entrance animation is staggered per page, not per list.

In the e2e run, scrolling to the end of the list showed the next 50 rows within about 250 ms.

## 3. Search and filters

- Typing is debounced by 250 ms (`SEARCH_DEBOUNCE_MS`), so "sydney" sends one request, not
  six. Clearing the box is immediate.
- The type chips (All, International, Domestic, Regional) are native radio inputs styled as
  pills. The region picker is a native `<select>`. Both combine with the text.
- Any text or filter switches to a feed for `GET /api/v2/airports/search`, which pages and
  reads ahead exactly like the full list. The header reads "158 of 7,189".
- **Previous results stay visible while a search loads.** The provider keeps showing the
  previous feed, dimmed, with a progress bar under the header (`isUpdating`), until the new
  query's first page arrives, then swaps. The search box never unmounts or loses focus.
- `FeedRegistry` keeps one feed per query (least recently used, 12 by default). The full list
  is pinned and never evicted. Clearing a search, or flipping back to a filter you just used,
  shows its results instantly, scrolled pages included.

A failed search shows its error below the search box, which stays usable. An empty result says
"No airports match “…”." or "No airports match these filters."

## 4. Opening an airport

- **Prefetch.** `AirportListItem` calls `details.prefetch(code)`:
  - after an 80 ms mouse hover, which ignores the pointer just passing over;
  - on keyboard focus;
  - as soon as a finger or mouse button goes down, about 100 to 300 ms before the click
    navigates.

  The detail request is usually done before the page opens.

- **AirportDetails** loads each code once. Concurrent callers share the request. Loaded
  airports and unknown codes are remembered for the session. Failures are stored and retried
  on the next view.
- **Instant header.** The provider remembers every summary it has seen in any page
  (`findSummary`). While the detail loads, `AirportDetailPlaceholder` shows that airport's
  real header (code, name, city, country) with skeleton cards, instead of a blank loader.
- **Deep links.** A deep link to an airport the list hasn't loaded shows the "Loading
  airport…" screen, then the details.
- **Back.** Back from the list uses browser history. The provider still holds every loaded
  page, so the list re-renders at once, scrolled where it was, with no new requests; the e2e
  test checks this.

## 5. Offline and failures

- **Network-first with a fallback.** `fetchPage()` and `fetchDetail()` save list pages and
  details in Cache Storage (`airports-api-v2`) as they arrive. When a request fails (offline,
  timeout, 5xx), the saved copy is returned and marked as served from the cache, with its
  age. 4xx answers never fall back.
- **Searches are not saved.** Queries are open-ended, so offline search shows an error with a
  retry, below the search box.
- **The banner.** `ConnectivityBanner` says how old the list on screen is ("You're offline.
  Showing airports saved 5 minutes ago."). It offers Retry when online.
- **Retry.** `AirportFeed.reload()` re-fetches every loaded page in parallel and swaps them in
  together, so the list doesn't jump.
- **Back online.** When the browser comes back online, a failed or stale feed reloads by itself
  and failed details are forgotten.
- **Unvisited details offline.** An airport whose details were never loaded keeps its header
  from the list, with "Details aren't saved for offline use", a reconnect hint and a retry.
  The offline e2e covers this ("tap into an unvisited airport").

The service worker is unchanged: it caches the app shell and leaves `/api/*` to the app.

## Trade-offs

- **Offline coverage is narrower than v1.** Before, one download put every airport on the
  device, so offline search and every detail worked. Now only the pages and airports you have
  seen are saved. That is the price of a ~220× smaller first load. A background sync over the
  paginated full-list endpoint could restore it if needed, for example when idle and on Wi-Fi.
- **Page numbers rather than cursors.** This suits a reference list that rarely changes; see
  [v2-api.md](v2-api.md#design-notes).
- **No virtualisation.** `content-visibility: auto` plus memoised rows keeps thousands of rows
  smooth in Chrome without a virtual-list dependency. Virtualising would also keep the DOM
  small on very long sessions, at the cost of more complex scroll restoration.
- **Search requests.** Searching now needs the network, where v1 searched in memory. The
  debounce, the 2 ms server search and the ~300-byte responses keep it feeling instant
  online.
