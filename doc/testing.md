# Testing the pagination change

```bash
npm test                                      # all unit tests (also run by the pre-commit hook)
npm run test:coverage                         # ...with coverage; fails below 95% in any category
npm run build && npm run test:e2e-pagination  # pagination, end to end, in headless Chrome
npm run build && npm run test:e2e-offline     # offline support, end to end, in headless Chrome
```

## Unit tests: one suite per module

There are 350 tests in 40 suites, all in Jest with React Testing Library.

| Area           | Module → suite                                                                                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared rules   | `v2/query.ts` → `v2/__tests__/query.test.ts`: parameter parsing and errors, paging edges, folding, ranking, filters, `toQueryString`                                               |
| Mock server    | `scripts/mock-api/settings.mjs`, `datasets.mjs`, `app.mjs` (v1), `v2.mjs` → `scripts/mock-api/__tests__/*`: the real Express app on a random port, called with `fetch`             |
| App API        | `app/api/v2/airports/**/route.ts` → `routes.test.ts`: 200/400/404/502, headers, paging and filters together                                                                        |
| Server source  | `v2/source.ts` → `source.test.ts`: both modes, index reuse, upstream failures, and the contract test below                                                                         |
| Payload checks | `v2/normalize.ts` → `normalize.test.ts`: summaries and envelope validation                                                                                                         |
| Browser client | `client.ts` → `requestJson` error mapping and logging; `v2/client.ts` → URLs, offline fallback rules; `v2/responseCache.ts` → Cache Storage round trip and failure tolerance       |
| Stores         | `v2/feed.ts` → read-ahead, de-duplication, failures, stale data, reload, dispose, registry eviction; `v2/details.ts` → de-duplication, missing codes, retries                      |
| React          | provider, `AirportList`, `AirportListItem`, `AirportFilters`, `AirportDetailScreen`, `AirportDetailPlaceholder`, `ConnectivityBanner`, `RefreshIndicator`, the hooks and the pages |

Some notes on how the tests work:

- **Realistic fakes.** `src/test/fakeApi.ts` serves fixture airports through the real
  `query.ts` paging and search, so component tests page and search exactly as the server
  would. `renderWithAirports()` wires it into the provider with an in-memory cache and no
  search debounce.
- **Scrolling without a layout engine.** jsdom has no layout, so `AirportList.test.tsx`
  replaces `IntersectionObserver` with a controllable fake. The test decides when the sentinel
  is near and asserts which pages are requested (including the read-ahead), when the spinner
  shows, that a failed page keeps its rows and isn't retried in a loop, and that the observer
  is re-armed after each page.
- **Controlled timing.** Deferred promises (`deferred()`) hold a response so loading states can
  be asserted. Fake timers cover the search debounce and the hover-intent delay.
- **Hydration tests.** `useAirportFeed.test.tsx` and `useHydrated.test.tsx` server-render a
  component with no data, let data arrive, then hydrate with `hydrateRoot`. They assert React
  reports no recoverable hydration error and shows the data right after.
- **Contract test.** `src/lib/airports/v2/__tests__/source.test.ts` starts the real Express
  mock as the upstream and checks that upstream mode and emulated mode return identical results
  for list pages, a page past the end, text search and filtered search.

## Coverage gate

`jest.config.ts` sets a global `coverageThreshold` of 95% for statements, branches, functions
and lines. Coverage is collected from `src/**` and from the mock server's modules
(`scripts/mock-api/**/*.mjs`).

Excluded from coverage:

- `layout.tsx` and the `mock-api-server.mjs` entry point, which only wire things together and
  are exercised by the e2e scripts;
- type-only files;
- test helpers.

Current result:

| Statements | Branches | Functions | Lines  |
| ---------- | -------- | --------- | ------ |
| 99.94%     | 99.40%   | 100%      | 99.94% |

The only uncovered branches are `Intl` fallbacks for runtimes without the needed ICU data.

## End to end: `npm run test:e2e-pagination`

`scripts/e2e-pagination.mjs` runs against a production build:

1. starts the Express mock (v2) on port 4310;
2. starts `next start` on port 3410, proxying `/api/v2` to the mock;
3. drives headless Google Chrome over the DevTools Protocol, recording every network request
   and its size on the wire.

There is no new dependency. The toolkit in `scripts/e2e/cdp.mjs` uses Node's built-in
`WebSocket` and the installed Chrome (`CHROME_PATH` overrides its location; `E2E_VERBOSE=1`
shows server output).

Checks (27 in total):

1. **First paint.** The page shows 50 rows and "7,189 airports". Page 1 is requested once (the
   layout's preload is reused) and is under 20 KB on the wire (about 1.6 KB measured). The v1
   full list is never requested. Page 2 is read ahead before any scrolling.
2. **Infinite scroll.** Scrolling to the end three times gives 200 rows. Pages 1 to 5 are
   requested in order, each once (page 5 is the read-ahead). No airport appears twice, rows
   match the API's order, and read-ahead pages appear within 1.5 s (about 250 ms measured).
3. **Search and filters.** Typing "san" one letter at a time sends one debounced request and
   shows "N of 7,189". Scrolling loads search page 2, and clearing the search restores the 200
   loaded rows. The International filter shows "259 of 7,189".
4. **Detail.** Tapping Aalborg loads `/api/v2/airports/AAL`. Back restores all 200 rows with no
   new list request.
5. **End of list.** On the alt dataset (578 airports), with the cache disabled, scrolling
   reaches "That's all 578 airports." There are exactly 12 page requests, no duplicates, and no
   load-more control left.
6. **No browser errors.** Every console error and uncaught exception is recorded. The list's
   first load and a deep-linked detail page must hydrate cleanly, and the whole run must end
   with no errors. This check catches React hydration mismatches (React error #418), which
   unit tests can't see in a real browser.

Sample run:

```text
✔ first page renders 50 rows
✔ header shows the full total
✔ page 1 is downloaded once (preload reused)
✔ page 1 is small (1589 bytes on the wire)
✔ the v1 full list is never requested
✔ page 2 is read ahead before scrolling
✔ scrolling appends pages until 200 rows
✔ pages are requested in order, each once (plus one read ahead)
✔ no airport appears twice
✔ rows follow the API order
✔ read-ahead pages appear quickly (slowest 264ms)
...
✔ exactly 12 pages were requested, no more
✔ no load-more control is left at the end

All pagination checks passed
```

## End to end: `npm run test:e2e-offline` (existing)

The offline e2e script is unchanged and still passes on v2:

- the list reloads offline from the saved pages;
- the banner explains the data is saved;
- tapping an unvisited airport shows its header from the list summary, with "Details aren't
  saved for offline use";
- a visited airport reloads from its saved detail;
- an unvisited page falls back to `/offline.html`.
