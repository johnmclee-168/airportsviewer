# Airports Viewer

A mobile-responsive web app that lets Qantas customers browse the airports Qantas
operates from. Built for the Qantas Code Challenge (Web).

- **Loading screen:** an animated loader with skeleton rows while airports are first fetched.
- **List screen:** every airport with its name and country, loaded 50 at a time from a
  paginated API as you scroll, with server-side search, type/region filters and a highlight on
  the last airport tapped.
- **Details screen:** a full page with currency, timezone (live local time and UTC offset),
  location (coordinates, elevation, map link) and airport type, with a way back to the list.
- **Nice-to-haves:** graceful API failure handling, offline support (data cache + service
  worker), animations and transitions, light/dark themes and reduced-motion support.

> **Pagination (v2 API).** The list, search and detail screens use a paginated v2 API instead
> of downloading all ~7,200 airports up front: the first screen needs ~1 KB instead of ~250 KB
> gzipped. The design, API reference and tests are documented in [`doc/`](doc/README.md).

## Tech stack

- [Next.js 16](https://nextjs.org/) (App Router, Cache Components) + React 19 + TypeScript
- [Tailwind CSS 4](https://tailwindcss.com/)
- Jest + React Testing Library (unit/component tests), headless Chrome over CDP (offline and
  pagination e2e)
- Husky + commitlint + lint-staged for commit hygiene

## Prerequisites

- Node.js >= 20.9 (developed on Node 26); the Express mock server needs Node >= 22.18
- npm >= 10
- Google Chrome (the target browser; also used by the offline e2e check)

## Getting started

```bash
npm install        # installs dependencies and the Husky git hooks
npm run dev        # http://localhost:3000, using the live Qantas API
```

No API key or `.env` file is needed. To work without the upstream API, use the local
snapshot instead:

```bash
npm run dev:mock
```

### Build and run in production mode

```bash
npm run build
npm start          # http://localhost:3000
```

The service worker (offline app shell) is only registered in production builds.

Production always uses the live Qantas API by default. The committed `.env.production`
sets `AIRPORTS_SOURCE=live`, an empty `AIRPORTS_UPSTREAM_URL`, no delay and no simulated
failure, and it takes priority over any `.env` file used for local work. Variables set in
the shell (or in `.env.production.local`) still win, so a mock can be chosen on purpose,
for example `AIRPORTS_SOURCE=mock npm start` (which `npm run test:e2e-offline` relies on).

### Run the tests

```bash
npm test                  # unit + component tests
npm run test:coverage     # ...with coverage; fails below 95% in any category (~99.9% today)
npm run build && npm run test:e2e-offline      # offline end-to-end check in headless Chrome
npm run build && npm run test:e2e-pagination   # pagination end-to-end check in headless Chrome
```

## Scripts

| Script                        | What it does                                      |
| ----------------------------- | ------------------------------------------------- |
| `npm run dev`                 | Dev server on http://localhost:3000 (live API)    |
| `npm run dev:mock`            | Dev server using the local mock API               |
| `npm run dev:fail`            | Dev server whose API always fails                 |
| `npm run mock:server`         | Express mock of the Qantas API (v1 + v2) on 4000  |
| `npm run mock:build-alt`      | Rebuild the alt dataset for the mock server       |
| `npm run dev:mock-server`     | Dev server that fetches v1 and v2 from the mock   |
| `npm run build`               | Production build (also type-checks)               |
| `npm start`                   | Serve the production build                        |
| `npm test`                    | Run the unit tests                                |
| `npm run test:coverage`       | Unit tests with a coverage report                 |
| `npm run test:e2e-offline`    | Offline end-to-end check (needs a build + Chrome) |
| `npm run test:e2e-pagination` | Pagination end-to-end check (build + Chrome)      |
| `npm run lint`                | ESLint                                            |
| `npm run typecheck`           | TypeScript without emitting                       |
| `npm run mock:refresh`        | Re-download the real API into the mock            |

## Project structure

```
src/
  app/
    layout.tsx               Root shell: header, AirportsProvider, banners, SW registration
    page.tsx                 / -> AirportList (master screen)
    airports/[code]/page.tsx /airports/SYD -> AirportDetailScreen (detail screen)
    api/airports/route.ts    v1: same-origin proxy for the whole Qantas list
    api/v2/airports/...      v2: paginated list, search and detail routes
    error.tsx, not-found.tsx Route error boundary and 404
  components/                UI components (each file starts with a summary comment)
  context/AirportsProvider   Client store: fetching, caching, selection, search text
  hooks/                     useNow, useOnlineStatus
  lib/airports/              Types, normaliser, server source, JSON fetcher, currency
                             lookup and display formatters
  lib/airports/v2/           Paging/search rules (shared with the mock), v2 server source,
                             browser client, offline page cache, feed and detail stores
  test/                      Fixtures and render helpers
public/sw.js, offline.html   Service worker and offline fallback page
mocks/airports.json          Snapshot of the real API (npm run mock:refresh)
mocks/airports-alt.json      Alt dataset for the mock server (npm run mock:build-alt)
scripts/                     Mock snapshot, Express mock API server (mock-api/) and e2e
                             scripts (e2e-offline, e2e-pagination, e2e/cdp toolkit)
doc/                         Pagination design, v2 API reference and testing notes
```

## How it works

### Data source and local mock

The browser never calls the Qantas API directly. The API has no paging and sends 3.9 MB per
request; see [the measurements below](#the-real-qantas-api-measured). The app calls its own
route handlers instead, which fetch the upstream data on the server and normalise it:

- `GET /api/v2/airports?page=&pageSize=`, `/api/v2/airports/search?q=&type=&region=` and
  `/api/v2/airports/[code]` serve the UI one page (or one airport) at a time. They proxy to a
  v2 upstream when `AIRPORTS_V2_UPSTREAM_URL` is set; otherwise they page and search the v1
  data on the server. See [doc/v2-api.md](doc/v2-api.md).
- `GET /api/airports` (v1) still returns the whole list as `{ airports: Airport[] }`.

On upstream failure both return `502 { error }`.

| Env var                     | Values           | Effect                                             |
| --------------------------- | ---------------- | -------------------------------------------------- |
| `AIRPORTS_SOURCE`           | `live` (default) | Fetch the Qantas endpoint (kept in memory for 1h)  |
|                             | `mock`           | Serve the local snapshot in `mocks/airports.json`  |
| `AIRPORTS_MOCK_DELAY_MS`    | number           | Add artificial latency (useful to see the loader)  |
| `AIRPORTS_SIMULATE_FAILURE` | `1`              | Every request fails with 503 (to see the error UI) |
| `AIRPORTS_UPSTREAM_URL`     | URL              | Fetch this URL instead of the Qantas endpoint      |
| `AIRPORTS_V2_UPSTREAM_URL`  | URL              | Proxy `/api/v2` to this v2 API (empty: emulate v2) |

```bash
AIRPORTS_MOCK_DELAY_MS=5000 npm run dev:mock    # slow API: see the loading animation
npm run dev:fail                                # failing API: see the error UI
```

To see which source is in use, open the browser console. Every airports request is logged
with the source the server reports in its `X-Airports-Source` response header:

```text
[airports] GET /api/airports started
[airports] GET /api/airports -> 200 in 245ms, 7189 airports (source: live https://api.qantas.com/flight/refData/airport)
```

The source is `live <url>` for the Qantas API, `mock mocks/airports.json`, `upstream <url>`
for a custom URL such as the Express mock server, or `simulated-failure`. v2 requests report
`upstream-v2 <url>` or `v2 emulated over <source>`. The browser never
calls `api.qantas.com` itself, so the Network tab only ever shows `/api/airports`.

### The real Qantas API, measured

Measured on 5 December 2026 from the development machine with `curl`: five uncompressed and three gzip
requests to `GET https://api.qantas.com/flight/refData/airport`.

| What                     | Result                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| Status, type             | `200`, `application/json;charset=UTF-8`, one JSON array, no envelope                              |
| Records                  | 7,190 airports in 229 countries (the committed snapshot has 7,189; QBU Bellevue, AU is new)       |
| Body, uncompressed       | 3,935,186 bytes (~3.9 MB; the app's normalised v1 copy is 2.6 MB)                                 |
| Body, gzip               | 358,627 bytes (~359 KB, 11:1). Brotli is not offered: `br` gets the uncompressed body             |
| Time to first byte       | 86–300 ms (DNS ~4 ms, TCP ~18 ms, TLS ~44 ms)                                                     |
| Total time, gzip         | 169–219 ms                                                                                        |
| Total time, uncompressed | 0.69–1.39 s                                                                                       |
| Caching                  | `Cache-Control: max-age=900` (15 minutes); no `ETag` or `Last-Modified`, so no cheap revalidation |
| CORS                     | `Access-Control-Allow-Origin: *`; the preflight allows `GET` only                                 |
| Paging, lookup           | None: `?page=2&pageSize=50` returns the full 3.9 MB, and `/SYD` is a 404                          |
| Other                    | Sets Akamai Bot Manager cookies (`_abck`, `bm_sz`); HSTS and `nosniff` headers                    |

The data quirks the normaliser handles are all still present in the live payload:

- 316 records have no hemisphere and 0/0 radians (unknown location);
- 3,716 records have elevation `-99999` (unknown);
- 14 records have no city name;
- 6,722 records have no state.

What this means for the app:

- **Pagination has to be built on top.** The real endpoint has no paging, search or
  single-airport lookup. Any client of it receives the full 3.9 MB (359 KB gzipped) every
  time. That is why the `/api/v2` routes fetch it once on the server, memoise it, and serve
  ~1 KB pages, searches and details from memory (see [doc/v2-api.md](doc/v2-api.md)).
- **Compression matters.** Gzip cuts the server's fetch from about 1 s to about 0.2 s. Node's
  `fetch` asks for gzip by default.
- **The server memo outlives the upstream cache.** The app memoises the list for 1 hour, while
  the upstream allows 15 minutes. Airports change rarely (one addition since the snapshot), so
  the hour is a deliberate trade-off; lower `CACHE_TTL_MS` in `src/lib/airports/source.ts` to
  follow the upstream exactly.
- **CORS is now open.** A browser could call the API directly, but the proxy still earns its
  place:
  - the browser would download 359 KB gzipped and parse 3.9 MB before showing anything,
    against ~1 KB per page;
  - there is no paging upstream;
  - the server normalises the data's quirks once;
  - the browser is kept away from the bot-protection cookies.
- **The mock snapshot is one airport behind.** Run `npm run mock:refresh` (and
  `npm run mock:build-alt`) to update it.

To re-measure:

```bash
URL=https://api.qantas.com/flight/refData/airport
curl -s -o /dev/null -w "%{http_code} %{size_download}B ttfb=%{time_starttransfer}s total=%{time_total}s\n" "$URL"
curl -s -o /dev/null -H "Accept-Encoding: gzip" -w "gzip %{size_download}B total=%{time_total}s\n" "$URL"
curl -s -D - -o /dev/null -H "Origin: http://localhost:3000" "$URL" | grep -iE "cache-control|access-control"
```

### Express mock API server (simulate a slow API)

`scripts/mock-api-server.mjs` is a small Express server that stands in for the Qantas API.
It serves mock airports at the same path as the real endpoint, `GET /flight/refData/airport`,
and waits a set time before each response. It also serves a paginated v2 API under
`/v2/flight/refData/airport` (`/list`, full records, `/search`, `/:code`); see
[doc/v2-api.md](doc/v2-api.md). Unlike `AIRPORTS_SOURCE=mock`, the app goes
through its real network code (`fetch`, timeout and error handling), so it is the closest
local copy of a slow upstream.

It can serve two datasets, so you can tell which response is on screen:

| Dataset | File                      | Contents                                                     |
| ------- | ------------------------- | ------------------------------------------------------------ |
| `full`  | `mocks/airports.json`     | Snapshot of the real API: 7,189 airports                     |
| `alt`   | `mocks/airports-alt.json` | Australia and New Zealand only (578), names end with `(alt)` |

With `alt`, the list header reads "578 airports" instead of "7,189 airports" and every name
is tagged, for example "Sydney (Kingsford Smith) (alt)". `alt` is built from the full
snapshot by `npm run mock:build-alt`; run it again after `npm run mock:refresh`.

| Env var             | Default | Effect                                          |
| ------------------- | ------- | ----------------------------------------------- |
| `MOCK_API_DELAY_MS` | `0`     | Response time in milliseconds for every request |
| `MOCK_API_DATASET`  | `full`  | Dataset to serve: `full` or `alt`               |
| `MOCK_API_PORT`     | `4000`  | Port the mock server listens on                 |

#### Quick start: a slow API

Run it in two terminals:

```bash
# Terminal 1: the mock API, answering every request after 5 seconds
MOCK_API_DELAY_MS=5000 npm run mock:server

# Terminal 2: the app, fetching airports from the mock API
npm run dev:mock-server
```

Open http://localhost:3000. The loading animation shows for about 5 seconds, and the mock
server logs each request with its response time and dataset:

```text
Mock Qantas API: http://localhost:4000/flight/refData/airport
Serving dataset "full" (7189 airports) with a 5000ms response time
GET /flight/refData/airport -> 200 in 5003ms (dataset: full)
```

`npm run dev:mock-server` sets `AIRPORTS_UPSTREAM_URL=http://localhost:4000/flight/refData/airport`.
If you change `MOCK_API_PORT`, start the app with a matching URL instead, for example
`AIRPORTS_UPSTREAM_URL=http://localhost:5000/flight/refData/airport npm run dev`.

#### Tell the initial load apart from the slow response

The app shows airports saved in the browser straight away, then replaces them when the
API answers. Switch datasets between loads to see each step:

1. Start both servers with no delay and the full dataset:

   ```bash
   npm run mock:server        # terminal 1
   npm run dev:mock-server    # terminal 2
   ```

2. Open http://localhost:3000 with DevTools > Network > **Disable cache** ticked (the API
   response is otherwise reused by the browser for 5 minutes). The list shows
   **7,189 airports** and is saved in the browser.
3. Without restarting anything, switch the mock to the alt dataset with a 5-second delay:

   ```bash
   curl -X POST "http://localhost:4000/__mock/settings?dataset=alt&delay=5000"
   ```

4. Reload the page. The saved **7,189 airports** appear at once with a thin progress bar
   under the header: that is the initial load, from the browser cache. After 5 seconds the
   slow response arrives and the list changes to **578 airports** with "(alt)" names.
5. To watch the full loading screen for the slow response instead, delete the entry in
   DevTools > Application > Cache Storage (or use a private window) and reload. The loader
   shows for 5 seconds, then the alt list appears.

Switch back with `curl -X POST "http://localhost:4000/__mock/settings?dataset=full&delay=0"`.

#### Other details

- **Change the defaults while running:** `POST /__mock/settings` takes `dataset` and/or
  `delay` query parameters; `GET /__mock/settings` shows the current values and the airport
  count per dataset. Changes last until the server restarts.
- **Override for one request:** add `?delay=<ms>` and/or `?dataset=<name>`, for example
  `curl "http://localhost:4000/flight/refData/airport?dataset=alt&delay=8000"`.
- **Check the server is up:** `curl http://localhost:4000/health`.
- **Every request is slow:** responses from a custom upstream URL are not kept in the app's
  1-hour in-memory cache, so each reload waits the full delay.
- **Very long delays become errors:** the app stops waiting for the upstream after 15s, so a
  delay of 16000 or more shows the "Airports are unavailable" error screen.
- **Stopping the mock server** while the app runs makes requests fail the same way.

The normaliser (`src/lib/airports/normalize.ts`) handles quirks found in the real data:

- `latitude`/`longitude` are unsigned degrees.minutes values (Sydney is `33.56` for 33°56′ S),
  so signed decimal degrees are derived from the `latitudeRadius`/`longitudeRadius` (radians)
  fields.
- 0/0 coordinates with no hemisphere mean "unknown location"; `-99999` elevation means
  "unknown".
- Some airports have no city name or state.

### Screens and navigation

`AirportsProvider` lives in the root layout, so the list is fetched once and shared by both
pages. Tapping a row is a real link to `/airports/{code}`, so deep links, new tabs and
refreshes work. The tapped row is remembered and highlighted. **Back** uses browser history
when you came from the list, which keeps the search text and scroll position. From a deep
link it goes to `/`.

There are ~7,200 airports, so the list loads 50 at a time from the v2 API. The next page is
downloaded in the background as soon as one is shown, and appended when you scroll near the
end (IntersectionObserver), with a **Show more** button as a fallback. Search (debounced) and
the type and region filters run on the server and page the same way; search matches code,
name, city and country, ignoring case and accents. Details come one airport at a time and are
prefetched when a row is hovered, focused or pressed. See
[doc/frontend-pagination.md](doc/frontend-pagination.md).

### Error handling

Failures become a typed `AirportsError` (`src/lib/airports/client.ts`) whose `kind` lets the
UI explain what happened in plain language:

| Kind      | When                                              | Shown as                   |
| --------- | ------------------------------------------------- | -------------------------- |
| `offline` | `navigator.onLine` is false                       | "You're offline"           |
| `timeout` | No response within 20s                            | "This is taking too long"  |
| `network` | `fetch` rejected (DNS, connection reset...)       | "Can't reach the server"   |
| `server`  | Non-2xx from `/api/airports` (e.g. upstream down) | "Airports are unavailable" |
| `invalid` | Response body isn't the expected shape            | "Something went wrong"     |

Every error state has a **Try again** button, and technical details sit behind a disclosure.
A failed load is retried automatically when the browser fires `online`. `app/error.tsx`
catches unexpected render errors, and `app/not-found.tsx` handles unknown URLs.

### Offline support and caching

Two layers keep the app usable without a network connection:

1. **API response cache** (`src/lib/airports/v2/responseCache.ts`). Each list page and
   airport detail is saved with its timestamp in the browser's Cache Storage as it arrives.
   Requests are network-first: when one fails (offline, timeout, server error), the saved copy
   is shown instead and a banner says how old it is, for example "You're offline. Showing
   airports saved 5 minutes ago." The banner has a Retry button when online, and stale data
   refreshes by itself when the connection returns. An airport whose details were never
   loaded still shows its name from the list, with a note that its details aren't saved for
   offline use. The full error screen appears only when nothing is saved.
2. **Service worker** (`public/sw.js`, production only). It caches the app shell so the app
   reopens offline. Pages and RSC payloads are network-first with a cache fallback, and
   hashed build assets are cache-first. Pages never visited fall back to `/offline.html`.
   `/api/*` is left to the data cache above, so the UI knows how old the data is.

To try it, run `npm run build && AIRPORTS_SOURCE=mock npm start` and open
http://localhost:3000. Then in Chrome DevTools > Network, choose **Offline** and reload,
search, and open airports. `npm run test:e2e-offline` automates this flow and checks:

- reloading the list offline,
- tapping into an airport you haven't opened before,
- reloading an airport you have visited,
- the offline fallback page.

### Animations

- **Loading screen:** a plane orbits a pulsing globe above shimmering skeleton rows. If the
  load passes 3s and then 10s, the message changes to reassure the user.
- **Background refresh:** an indeterminate progress bar sits under the header.
- **Transitions:** list rows cascade in, the detail page slides in from the right and its
  cards stagger in. Selection highlights and error/offline banners fade in.
- **Reduced motion:** everything respects `prefers-reduced-motion`.

## Assumptions and decisions

- **"Airports Qantas operates from".** The endpoint returns ~7,200 airports, and no field
  clearly means "Qantas operates here", so the app lists everything the API returns, as the
  brief describes. Search keeps the long list usable.
- **Currency isn't in the API.** It comes from the ISO country code via a country → ISO 4217
  table (`src/lib/airports/currency.ts`, current to 2026, e.g. Bulgaria and Croatia use EUR).
  `Intl` provides the currency name and symbol. A unit test checks that every country in the
  snapshot has a currency (Antarctica has none).
- **Timezone** shows the IANA zone, the current local time (refreshed every 30s) and the UTC
  offset. `Intl` handles daylight saving.
- **Proxy route rather than calling the API from the browser.** The API originally sent no
  CORS headers. As of December 2026 it allows any origin, but the proxy still lets the server
  fetch the 3.9 MB list once, normalise it, cache it for an hour and serve small pages (see
  [the measurements](#the-real-qantas-api-measured)).
- **Paginated v2 API rather than one big download.** The first screen needs one ~1 KB page
  instead of ~250 KB gzipped (2.6 MB of JSON to parse). Search moves to the server. The real
  Qantas API has no v2, so the app's `/api/v2` routes emulate it over the memoised v1 data,
  and the Express mock implements it for testing; both share one set of rules
  (`src/lib/airports/v2/query.ts`). Trade-off: offline use covers the pages and airports
  already seen, not the whole list. See [doc/](doc/README.md).
- **Client-side stores rather than server-rendered pages.** Loaded pages and details live in
  a provider for the session, so going back to the list is instant and keeps its scroll
  position.
- **The mock snapshot is committed** (~3.9 MB, marked `linguist-generated`). The app can run
  and be tested without the upstream API, and the data-quality tests use real records.

## Trade-offs and what I'd do with more time

- **Virtualise the list** (e.g. TanStack Virtual) instead of paging, for smoother scrolling
  through all 7,200 rows on low-end phones.
- **Background offline sync**: walk the paginated full-list endpoint when idle (and on Wi-Fi)
  so offline search and every detail work again, as they did with the single download.
- **Playwright e2e suite** covering the main flows across viewports, plus visual regression
  tests. The current e2e scripts cover offline support and pagination.
- **Add a map** to the detail page (e.g. MapLibre with cached tiles) instead of a link out
  to Google Maps.
- **Group or filter by country/region** and add a "Qantas network" filter, if the API owner
  confirms which flag (`onlineIndicator`?) means Qantas operates there.
- **Monitoring:** error reporting (e.g. Sentry) behind the existing `console.error` hooks.

## Commit conventions

A Husky `commit-msg` hook (commitlint) checks every commit. Messages must start with one of
these types:

```
feature(scope): add something new
fix(scope): fix a bug
hotfix(scope): urgent production fix
chore(scope): tooling, docs, housekeeping
```

The `pre-commit` hook lints the staged files and runs the unit tests. Work was done in
stage branches, each branched from the previous one: `feature/setup` → `feature/test-env` →
`feature/list` → `feature/detail` → `feature/api-failure` → `feature/caching` →
`feature/animation`, then `feature/e2e-server-simulate-slow-loading` → `feature/pagination`
(the v2 API and infinite scroll; see [doc/README.md](doc/README.md#commits-on-this-branch)).

## AI tools used

This project was built with **Claude Code** (Anthropic) as a pair programmer:

- **Scaffolding:** generated the Next.js/Tailwind/Jest/Husky setup and read the bundled
  Next.js 16 docs to pick up API changes, e.g. `error.tsx` now receives `retry()`, and
  `useParams()` needs a Suspense boundary under Cache Components.
- **Data analysis:** inspected the real API payload to find the quirks listed above
  (coordinate format, sentinels, missing fields, CORS headers, no currency field), and
  re-measured the live endpoint's size, timing, caching and CORS for the README.
- **Implementation and tests:** wrote the components, data layer and unit tests stage by
  stage, running build, lint and tests before each commit.
- **Debugging and verification:** drove the app in a browser to check mobile and desktop
  layouts. It also wrote the headless-Chrome script that showed the offline flow works,
  including tapping into an airport that was never visited.

- **Pagination (v2):** designed the paginated API and the read-ahead feed store, wrote the
  mock endpoints, route handlers, UI changes and tests, and measured the result with the
  headless-Chrome pagination check (page sizes on the wire, request order, scroll latency).

Every change was reviewed and committed incrementally; the commit history shows each step.
