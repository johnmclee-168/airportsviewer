# Pagination (feature/pagination)

This folder documents the change that moved Airports Viewer from "download every airport,
then show the list" to a paginated v2 API with infinite scrolling.

| Document                                         | What it covers                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------- |
| [v2-api.md](v2-api.md)                           | The v2 endpoints: the Express mock server and the app's `/api/v2`   |
| [frontend-pagination.md](frontend-pagination.md) | How the list loads, scrolls, searches and opens details, and why    |
| [testing.md](testing.md)                         | Unit tests per module, the coverage gate, and the end-to-end checks |

## Why

The Qantas endpoint returns all ~7,200 airports in one response. Before this change the app
downloaded the whole list (2.6 MB of JSON, 248 KB gzipped) before showing anything, then
paged through it on the client. On a slow phone connection the first screen waited for the
entire download and a 2.6 MB JSON parse.

Measured on the production build (mock data, local server):

| Request                                    | Raw         | Gzipped   |
| ------------------------------------------ | ----------- | --------- |
| v1 `GET /api/airports` (everything)        | 2,603,733 B | 247,700 B |
| v2 `GET /api/v2/airports?page=1` (50 rows) | 5,941 B     | 1,136 B   |
| v2 `GET /api/v2/airports/search?q=syd`     | 1,368 B     | 322 B     |
| v2 `GET /api/v2/airports/SYD` (one detail) | 384 B       | 228 B     |

The first screen now needs about 1/220 of the data. In the end-to-end test, rows for the next
page appear within about 250 ms of scrolling to the end, because the page has already been
downloaded in the background.

## What changed, at a glance

```
Browser                         Next.js server                    Upstream
-------                         --------------                    --------
AirportList (infinite scroll)
  └ AirportFeed ── page N ────▶ GET /api/v2/airports ──────┐
  (read-ahead N+1)              GET /api/v2/airports/search ┼──▶ v2 mock: /v2/flight/refData/airport/...
AirportDetailScreen                                         │    (AIRPORTS_V2_UPSTREAM_URL)
  └ AirportDetails ───────────▶ GET /api/v2/airports/[code]┘
                                         │                   or emulated over v1:
                                         └─────────────────────▶ api.qantas.com/flight/refData/airport
                                                                  (memoised 1 h, paged in memory)
```

1. **Shared rules.** `src/lib/airports/v2/query.ts` defines parameter validation, paging,
   filtering and search ranking once. Both the Express mock and the Next.js routes import it.
   The mock loads the `.ts` file directly through Node's built-in type stripping, so they can't
   drift apart.
2. **Mock server.** `scripts/mock-api/` was split into testable modules, and v2 endpoints were
   added: a simple list, a full list (original record shape), search with filters, and detail.
   All lists are paginated.
3. **App API.** `src/app/api/v2/airports/...` serves pages to the browser. The routes proxy to
   a v2 upstream when `AIRPORTS_V2_UPSTREAM_URL` is set. Otherwise (as in production, because
   the real Qantas API has no v2 yet) they emulate v2 over the memoised v1 list.
4. **Front end.** The list loads 50 airports at a time as you scroll. Each next page is read
   ahead in the background, and search and filters run on the server. Details come from the
   detail API: they are prefetched on hover, focus or press, and the list's summary is shown
   straight away while they load. List pages and details are saved for offline use.
5. **Tests.** There are per-module Jest suites, with a 95% coverage gate on every category
   (currently 99.9% statements, 99.5% branches, 100% functions, 99.9% lines). A new
   headless-Chrome end-to-end check covers pagination, and the existing offline e2e still passes.

## Try it

```bash
npm install

# Against the mock v2 API (two terminals)
npm run mock:server        # Express mock with v1 + v2 on :4000
npm run dev:mock-server    # app proxying /api/v2 to the mock

# Or with no mock server: v2 emulated over the live Qantas API
npm run dev

# Checks
npm run test:coverage                       # unit tests + 95% coverage gate
npm run build && npm run test:e2e-pagination  # pagination end-to-end (headless Chrome)
npm run build && npm run test:e2e-offline     # offline end-to-end
```

Open http://localhost:3000. Then:

- open DevTools > Network and filter by `api/v2` to watch pages load as you scroll;
- type in the search box, or pick **International** or a region, to watch server-side search
  pages;
- hover a row and watch its detail request go out before you click.

The mock server needs Node >= 22.18, for its built-in TypeScript type stripping. The app itself
still runs on Node >= 20.9.

## Commits on this branch

| Commit    | Summary                                                                        |
| --------- | ------------------------------------------------------------------------------ |
| `8658dc0` | Shared v2 query rules for paging, filtering and search                         |
| `b8f9bb9` | Split the Express mock server into testable modules (no behaviour change)      |
| `2892fd8` | Mock server: paginated v2 list, full list, search and detail endpoints         |
| `4387e91` | App: paginated `/api/v2` list, search and detail routes (upstream or emulated) |
| `430b0f0` | Browser-side v2 client, offline page cache, paged feed store, detail store     |
| `ccecf5e` | Front end: infinite scroll, server search and filters, detail API, preload     |
| `5d338d3` | Headless-Chrome end-to-end check for pagination                                |
| `612d745` | Cover every module and enforce 95% coverage in all categories                  |
| (latest)  | Hook tests, documentation in `doc/` and README updates                         |

Nothing on this branch has been pushed to `origin`.
