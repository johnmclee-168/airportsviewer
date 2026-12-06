/**
 * Server-side data source for the /api/v2 routes (list, search, detail).
 *
 * Two modes, picked from the environment:
 * - "upstream": AIRPORTS_V2_UPSTREAM_URL points at a v2 API, today the Express
 *   mock (`npm run mock:server`). Every call is proxied page by page and the
 *   payload is validated and normalised.
 * - "emulated" (default): the real Qantas API has no v2 yet, so the full v1 list
 *   from getAirports() (memoised for an hour) is paged and searched here, with
 *   the same rules (./query.ts) the mock server uses. A search index is built
 *   once per dataset and reused while the memoised list is.
 *
 * AIRPORTS_MOCK_DELAY_MS and AIRPORTS_SIMULATE_FAILURE apply in both modes.
 */
import { normalizeAirport } from "../normalize";
import {
  describeSource,
  getAirports,
  simulateUpstream,
  UpstreamError,
  type SourceEnv,
} from "../source";
import type { Airport, RawAirport } from "../types";
import { isPaged, normalizeSummary, summarize } from "./normalize";
import {
  createSearchIndex,
  paginate,
  toQueryString,
  type PageRequest,
  type SearchFields,
  type SearchFilters,
  type SearchIndex,
} from "./query";
import type { AirportPageBody, RawAirportSummary } from "./types";

const UPSTREAM_TIMEOUT_MS = 15_000;

export interface V2Source {
  /** Where the data comes from, sent in the X-Airports-Source header. */
  readonly description: string;
  /** One page of the whole list, in name order. */
  list(page: PageRequest): Promise<AirportPageBody>;
  /** One page of the airports matching `filters`, best matches first. */
  search(filters: SearchFilters, page: PageRequest): Promise<AirportPageBody>;
  /** One airport, or null when there is no airport with that code. */
  detail(code: string): Promise<Airport | null>;
}

/** The v2 upstream base URL (e.g. http://localhost:4000/v2/flight/refData/airport), or null. */
export function resolveV2UpstreamUrl(env: SourceEnv = process.env): string | null {
  // Trailing slashes are dropped so paths can be appended as "/list", "/SYD", ...
  return env.AIRPORTS_V2_UPSTREAM_URL?.trim().replace(/\/+$/, "") || null;
}

/** Human-readable source for the X-Airports-Source header. */
export function describeV2Source(env: SourceEnv = process.env): string {
  if (env.AIRPORTS_SIMULATE_FAILURE === "1") return "simulated-failure";
  const upstream = resolveV2UpstreamUrl(env);
  return upstream ? `upstream-v2 ${upstream}` : `v2 emulated over ${describeSource(env)}`;
}

/**
 * Picks the mode for this request. Created per request, so a changed
 * environment (e.g. in tests) takes effect immediately; the expensive state
 * (memoised list, search index) lives in module-level caches instead.
 */
export function createV2Source(env: SourceEnv = process.env): V2Source {
  const upstream = resolveV2UpstreamUrl(env);
  return upstream ? upstreamSource(upstream, env) : emulatedSource(env);
}

// ---------------------------------------------------------------------------
// Emulated: page and search the full v1 list in memory.

/** Maps a normalised airport onto the fields the shared search rules look at. */
function searchFieldsOf(airport: Airport): SearchFields {
  return {
    code: airport.code,
    name: airport.name,
    city: airport.city.name,
    countryCode: airport.country.code,
    countryName: airport.country.name,
    regionCode: airport.region.code,
    international: airport.international,
    domestic: airport.domestic,
    regional: airport.regional,
  };
}

/** Index per memoised list; dropped automatically when the list is replaced. */
const indexes = new WeakMap<Airport[], SearchIndex<Airport>>();

/**
 * The search index for a list, built on first use. getAirports() returns the
 * same array while its memo is valid, so the index (folding ~7,200 records) is
 * built once per hour, not once per request.
 */
function indexFor(airports: Airport[]): SearchIndex<Airport> {
  let index = indexes.get(airports);
  if (!index) {
    index = createSearchIndex(airports, searchFieldsOf);
    indexes.set(airports, index);
  }
  return index;
}

/** Cuts one page from full airports and trims only that page to summaries. */
function toPageBody(items: Airport[], page: PageRequest): AirportPageBody {
  const { data, pagination } = paginate(items, page);
  // Summarise after paging: 50 objects per request instead of 7,200.
  return { airports: data.map(summarize), pagination };
}

/**
 * v2 on top of v1: getAirports() supplies the whole normalised list (memoised,
 * already in name order), and paging/search happen here in memory.
 */
function emulatedSource(env: SourceEnv): V2Source {
  return {
    description: describeV2Source(env),
    /** The list in name order, one page at a time. */
    async list(page) {
      return toPageBody(await getAirports(env), page);
    },
    /** Rank and filter the whole list, then page the ordered matches. */
    async search(filters, page) {
      return toPageBody(indexFor(await getAirports(env)).search(filters), page);
    },
    /** Map lookup in the index; null becomes a 404 in the route. */
    async detail(code) {
      return indexFor(await getAirports(env)).find(code) ?? null;
    },
  };
}

// ---------------------------------------------------------------------------
// Upstream: proxy to a real v2 API.

/** GETs JSON from the upstream; 404 resolves to null, other failures throw UpstreamError. */
async function getUpstreamJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      // Give up after 15 s, before the browser's own 20 s timeout.
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      // Never let Next.js cache upstream pages; caching is decided by our headers.
      cache: "no-store",
    });
  } catch (cause) {
    throw new UpstreamError(`Could not reach the airports service: ${String(cause)}`);
  }
  // 404 is a valid answer for a detail lookup ("no such airport").
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new UpstreamError(`Airports service responded with ${response.status}`, response.status);
  }
  return response.json().catch(() => {
    throw new UpstreamError("Airports service returned invalid JSON");
  });
}

/** The upstream answered 200 with something that isn't what v2 promises. */
function invalidPayload(): UpstreamError {
  return new UpstreamError("Airports service returned an unexpected payload");
}

/**
 * v2 proxied to a real v2 API. Parameters were validated by the route already,
 * so they are forwarded as is; the upstream does the paging and searching.
 */
function upstreamSource(base: string, env: SourceEnv): V2Source {
  /** Fetches one upstream page, checks the { data, pagination } envelope, normalises items. */
  const getPage = async (path: string): Promise<AirportPageBody> => {
    await simulateUpstream(env);
    const body = await getUpstreamJson(`${base}${path}`);
    // A page must have pagination metadata, or the browser can't tell if there is more.
    if (!isPaged<RawAirportSummary>(body)) throw invalidPayload();
    // Upstream pagination is passed through unchanged: same page, same totals.
    return { airports: body.data.map(normalizeSummary), pagination: body.pagination };
  };

  return {
    description: describeV2Source(env),
    // e.g. GET {base}/list?page=2&pageSize=50
    list: (page) => getPage(`/list${toQueryString({ ...page })}`),
    // e.g. GET {base}/search?q=syd&type=international&page=1&pageSize=50 (null filters omitted)
    search: (filters, page) => getPage(`/search${toQueryString({ ...filters, ...page })}`),
    /** GET {base}/{code}: the full upstream record, normalised; null on 404. */
    async detail(code) {
      await simulateUpstream(env);
      const body = await getUpstreamJson(`${base}/${encodeURIComponent(code)}`);
      if (body === null) return null;
      if (typeof (body as RawAirport).airportCode !== "string") throw invalidPayload();
      return normalizeAirport(body as RawAirport);
    },
  };
}
