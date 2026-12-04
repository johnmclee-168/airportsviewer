# v2 airports API

Two layers serve v2. The browser only ever talks to the second.

1. **Upstream v2**: the Express mock of the Qantas API (`npm run mock:server`). It stands in
   for a paginated Qantas endpoint that does not exist yet. It answers in the Qantas record
   shape.
2. **App v2**: the Next.js route handlers under `/api/v2/airports`. They are same-origin
   (the Qantas API has no paging and sends 3.9 MB per request), validate input, normalise records into the shape the UI
   uses, and either proxy to the upstream v2 or emulate it.

Both layers apply the same rules from `src/lib/airports/v2/query.ts`.

## Common rules

### Paging

| Parameter  | Default | Accepted         | On bad input                                    |
| ---------- | ------- | ---------------- | ----------------------------------------------- |
| `page`     | `1`     | integer >= 1     | 400 `page must be a positive integer`           |
| `pageSize` | `50`    | integer 1 to 200 | 400 `pageSize must be an integer from 1 to 200` |

- Pages are 1-based.
- A page past the end is a normal empty page, not an error.
- A repeated parameter, such as `?page=1&page=2`, is rejected rather than guessed.
- The maximum of 200 per page means no single request can fetch the whole dataset.

Lists are ordered by airport name, then code, using `byNameThenCode`. Every list response
carries:

```json
"pagination": {
  "page": 2,
  "pageSize": 50,
  "totalItems": 7189,
  "totalPages": 144,
  "hasNextPage": true,
  "hasPreviousPage": true
}
```

### Search and filters

| Parameter | Meaning                                                             | On bad input         |
| --------- | ------------------------------------------------------------------- | -------------------- |
| `q`       | Free text over code, name, city and country, at most 100 characters | 400 if longer        |
| `country` | ISO 3166-1 alpha-2 country code, case-insensitive (`AU`, `gb`)      | 400 if not 2 letters |
| `region`  | Qantas region code: `AU`, `SP`, `AS`, `ME`, `EU`, `AF`, `AM`        | 400 if not 2 letters |
| `type`    | `international`, `domestic` or `regional`                           | 400 if anything else |

Matching ignores case and accents ("zurich" finds "Zürich"). Results are ranked:

1. an exact code match (`syd` puts SYD first);
2. names or cities that start with the text;
3. records where every word of the text appears somewhere in the code, name, city or country,
   so "heathrow kingdom" finds London (Heathrow).

Within a rank, results keep the name order. Filters combine with each other and with `q`.

The search index folds every record once per dataset (`createSearchIndex`), so each query is a
single pass of plain string checks. On the mock server, a search over all 7,189 airports takes
about 2 ms.

## Upstream v2: the Express mock

Base path: `http://localhost:4000/v2/flight/refData/airport` (`scripts/mock-api/v2.mjs`).

| Endpoint                                | Returns                                            |
| --------------------------------------- | -------------------------------------------------- |
| `GET /v2/flight/refData/airport/list`   | Simple list: `{ data: Summary[], pagination }`     |
| `GET /v2/flight/refData/airport`        | Full list: `{ data: RawAirport[], pagination }`    |
| `GET /v2/flight/refData/airport/search` | Simple list matching `q`/`country`/`region`/`type` |
| `GET /v2/flight/refData/airport/:code`  | One `RawAirport`, or 404 `{ error }`               |

The **simple list** item is a projection of the Qantas record: just what a list row needs, in
the same nested shape, so clients can share their parsing. It is about 150 bytes instead of
about 550.

```json
{
  "airportCode": "SYD",
  "airportName": "Sydney (Kingsford Smith)",
  "city": { "cityCode": "SYD", "cityName": "Sydney" },
  "country": { "countryCode": "AU", "countryName": "Australia" }
}
```

The **full list** is the original v1 record shape (`RawAirport`), paginated. It suits a
consumer that needs complete records, such as a bulk sync. The app's UI doesn't use it: the
list needs summaries, and details come one at a time.

Everything from the v1 mock still applies to v2:

- `?dataset=full|alt` and `?delay=<ms>` override the defaults per request;
- `POST /__mock/settings` changes the defaults while the server runs;
- every data response sets `X-Mock-Dataset`;
- a client that disconnects cancels its pending delayed response.

Invalid parameters answer 400 immediately, with no delay.

```bash
npm run mock:server
curl "http://localhost:4000/v2/flight/refData/airport/list?page=2&pageSize=3"
curl "http://localhost:4000/v2/flight/refData/airport/search?q=sydney&type=international"
curl "http://localhost:4000/v2/flight/refData/airport?page=1&pageSize=1"     # full record
curl "http://localhost:4000/v2/flight/refData/airport/syd"
curl "http://localhost:4000/v2/flight/refData/airport/list?dataset=alt&delay=2000"
```

The v1 endpoint, `GET /flight/refData/airport`, is unchanged.

### How the mock runs TypeScript

The mock imports `src/lib/airports/v2/query.ts` directly:

```js
import { paginate, parsePageRequest, parseSearchFilters } from "../../src/lib/airports/v2/query.ts";
```

Node (>= 22.18) strips the types at load time, so there is no build step. For this to work,
`query.ts` has no runtime imports and uses only erasable TypeScript (no enums, namespaces or
parameter properties). `npm run mock:server` passes `--disable-warning=MODULE_TYPELESS_PACKAGE_JSON`
to hide Node's notice that the file is parsed as an ES module.

Datasets are sorted, summarised and indexed once at start-up (`datasets.mjs`). The v1 route
still sends the original JSON text byte for byte.

## App v2: `/api/v2/airports`

| Endpoint                                                                | Returns                                      |
| ----------------------------------------------------------------------- | -------------------------------------------- |
| `GET /api/v2/airports?page=&pageSize=`                                  | `{ airports: AirportSummary[], pagination }` |
| `GET /api/v2/airports/search?q=&country=&region=&type=&page=&pageSize=` | same shape                                   |
| `GET /api/v2/airports/[code]`                                           | `{ airport: Airport }`                       |

`AirportSummary` is `{ code, name, city: { code, name }, country: { code, name } }`. `Airport` is
the same normalised record the detail page always used: signed decimal coordinates, `null`
for unknown elevation or state, the city name falling back to the airport name, and so on.

| Status | When                                                                                              | Caching                                            |
| ------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 200    | Success                                                                                           | `public, max-age=300, stale-while-revalidate=3600` |
| 400    | Bad paging/filter parameter, or a code that isn't 3 characters                                    | none                                               |
| 404    | No airport has that code                                                                          | none                                               |
| 502    | The upstream failed; the message is passed on, or replaced by a generic one for unexpected errors | none                                               |

Every response, success or failure, sends `X-Airports-Source`, naming where the data came
from:

- `upstream-v2 http://localhost:4000/v2/flight/refData/airport`
- `v2 emulated over live https://api.qantas.com/flight/refData/airport`
- `v2 emulated over mock mocks/airports.json`
- `simulated-failure`

The browser console logs this for every request, for example:

```text
[airports] GET /api/v2/airports?page=2&pageSize=50 -> 200 in 31ms, page 2/144, 50 of 7189 airports (source: upstream-v2 http://localhost:4000/v2/flight/refData/airport)
```

### Two modes

`src/lib/airports/v2/source.ts` picks the mode from the environment:

| Mode         | When                              | How                                                                                              |
| ------------ | --------------------------------- | ------------------------------------------------------------------------------------------------ |
| **upstream** | `AIRPORTS_V2_UPSTREAM_URL` is set | Proxies each call to the v2 API, validates the `{ data, pagination }` envelope, normalises items |
| **emulated** | otherwise (including production)  | Pages and searches the v1 list from `getAirports()` in memory                                    |

In emulated mode:

- The v1 list comes from the live Qantas API (memoised for 1 hour), the mock snapshot (now
  also memoised), or `AIRPORTS_UPSTREAM_URL`.
- The search index is cached per memoised list in a `WeakMap`, so it is rebuilt only when the
  list is.
- The browser still downloads one page at a time, even though the server holds the full list.

`AIRPORTS_MOCK_DELAY_MS` and `AIRPORTS_SIMULATE_FAILURE=1` work in both modes.

A contract test (`src/lib/airports/v2/__tests__/source.test.ts`) runs the real Express mock as
the upstream and asserts both modes return identical pages for the same data.

### Environment variables

| Variable                    | Effect                                                                |
| --------------------------- | --------------------------------------------------------------------- |
| `AIRPORTS_V2_UPSTREAM_URL`  | Base URL of a v2 API to proxy to. Empty means emulate v2.             |
| `AIRPORTS_UPSTREAM_URL`     | (v1, unchanged) The full-list URL that emulation reads from           |
| `AIRPORTS_SOURCE`           | (v1, unchanged) `live` or `mock`                                      |
| `AIRPORTS_MOCK_DELAY_MS`    | Artificial latency for every request                                  |
| `AIRPORTS_SIMULATE_FAILURE` | `1` makes every request fail with 503, surfaced to the browser as 502 |

`.env.production` pins `AIRPORTS_V2_UPSTREAM_URL=` (empty), so a production build always
emulates v2 over the live Qantas API unless the shell overrides it. `npm run dev:mock-server`
sets both upstream URLs to the local mock.

The v1 route, `GET /api/airports`, is unchanged and still tested. The UI no longer calls it.

## Design notes

- **Page numbers rather than cursors.** The data is a fixed reference list that changes rarely.
  Page numbers let the client read ahead, refresh several pages in parallel, and cache each page
  under a stable URL for offline use. If the data changed between two page requests, an airport
  could appear twice or be skipped. The client drops duplicates, and a refresh reloads every
  loaded page together. A cursor (for example the last name/code pair) would be the next step
  if the data became volatile.
- **An envelope rather than headers.** `{ data, pagination }` keeps the metadata with the page,
  which also suits caching and logging, and the full record shape stays recognisable inside
  `data`.
- **Rules in one place.** The app server and the mock share `query.ts` for validation, paging
  and search, and the browser uses it to build query strings. A bad request fails the same way
  in both servers, and route tests and mock tests check the same rules.
