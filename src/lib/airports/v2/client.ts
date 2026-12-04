/**
 * Browser-side client for the paginated /api/v2 routes.
 *
 * - fetchPage(): one page of the list (no search, no filters) or of a search.
 * - fetchDetail(): one airport's full details, or null when it doesn't exist.
 *
 * Requests are network-first. List pages and details are saved in the
 * ResponseCache as they arrive; when the network fails (offline, timeout,
 * server error), the saved copy is returned with `fromCache: true`, its age and
 * the error that caused the fallback, so the UI can say it is showing saved data.
 * 4xx answers are deterministic and never fall back.
 */
import type { Airport } from "../types";
import { AirportsError, requestJson } from "../client";
import { isPagination } from "./normalize";
import { toQueryString, type AirportType } from "./query";
import type { ResponseCache } from "./responseCache";
import type { AirportDetailBody, AirportPageBody } from "./types";

export const V2_ENDPOINT = "/api/v2/airports";
/** Items per page. Fixed, so cached pages line up with future requests. */
export const PAGE_SIZE = 50;

/** What the list shows: free text plus filters. All empty means "browse everything". */
export interface FeedQuery {
  /** Search text as typed (trimmed when sent). */
  q: string;
  /** Airport type filter, or null for all types. */
  type: AirportType | null;
  /** Qantas region code filter, or null for all regions. */
  region: string | null;
}

export const BROWSE_QUERY: FeedQuery = { q: "", type: null, region: null };

/** True when the query has no text and no filters, so the plain list endpoint is used. */
export function isBrowseQuery({ q, type, region }: FeedQuery): boolean {
  return !q.trim() && !type && !region;
}

/** Stable identity of a query, e.g. for caching its feed. */
export function feedKey(query: FeedQuery): string {
  // Same rules as the request URL (trimmed text, empty values dropped), so
  // " syd" and "syd" share a feed; "?" stands for the plain list.
  return toQueryString({ q: query.q.trim(), type: query.type, region: query.region }) || "?";
}

/**
 * URL of one page: the plain list endpoint when browsing, otherwise the search
 * endpoint with the text and filters. Also the offline cache key for the page.
 *   pageUrl(BROWSE_QUERY, 2) -> "/api/v2/airports?page=2&pageSize=50"
 *   pageUrl({ q: "syd", ... }, 1) -> "/api/v2/airports/search?q=syd&page=1&pageSize=50"
 */
export function pageUrl(query: FeedQuery, page: number, pageSize = PAGE_SIZE): string {
  if (isBrowseQuery(query)) return `${V2_ENDPOINT}${toQueryString({ page, pageSize })}`;
  const params = { q: query.q.trim(), type: query.type, region: query.region, page, pageSize };
  return `${V2_ENDPOINT}/search${toQueryString(params)}`;
}

/** URL of one airport's details, e.g. "/api/v2/airports/SYD" (code upper-cased and escaped). */
export function detailUrl(code: string): string {
  return `${V2_ENDPOINT}/${encodeURIComponent(code.trim().toUpperCase())}`;
}

/** A response, and whether it came from the offline cache instead of the network. */
export interface Fetched<T> {
  value: T;
  fromCache: boolean;
  /** When the value was fetched from the network (epoch ms). */
  savedAt: number;
  /** Why the cache was used; null for a fresh response. */
  error: AirportsError | null;
}

export interface RequestOptions {
  /** Cancels the request (the feed aborts on reload/dispose). */
  signal?: AbortSignal;
  /** Where responses are saved and, on failure, read back from. */
  cache: ResponseCache;
}

/** A list page: an `airports` array plus complete pagination metadata. */
function isPageBody(body: unknown): body is AirportPageBody {
  const candidate = body as Partial<AirportPageBody> | null;
  return Boolean(
    candidate && Array.isArray(candidate.airports) && isPagination(candidate.pagination),
  );
}

/** A detail response: `{ airport }` with at least a code. */
function isDetailBody(body: unknown): body is AirportDetailBody {
  return typeof (body as Partial<AirportDetailBody> | null)?.airport?.code === "string";
}

/** 4xx: the request itself is wrong (or the airport doesn't exist); a cached copy can't help. */
const isClientError = (error: AirportsError) =>
  error.status !== undefined && error.status >= 400 && error.status < 500;

/**
 * GETs `url`, saving good responses when `persist` is set and serving the saved
 * copy if the request fails for a reason a retry might fix.
 */
async function networkFirst<T>(
  url: string,
  {
    signal,
    cache,
    persist,
    ...json
  }: RequestOptions & {
    persist: boolean;
    validate: (body: unknown) => body is T;
    describe?: (body: T) => string;
  },
): Promise<Fetched<T>> {
  try {
    // 1. Network first: always try for fresh data.
    const value = await requestJson(url, { signal, ...json });
    const savedAt = Date.now();
    // 2. Save it for offline use. Not awaited: the UI shouldn't wait on storage.
    if (persist) void cache.write(url, value, savedAt);
    return { value, fromCache: false, savedAt, error: null };
  } catch (error) {
    // 3. Decide whether a saved copy may stand in. Not for caller aborts (not an
    //    AirportsError), not for 4xx answers, and not for unsaved kinds (searches).
    if (!(error instanceof AirportsError) || isClientError(error) || !persist) throw error;
    // 4. Offline, timeout, network or 5xx: fall back to the saved copy, if any.
    const saved = await cache.read<T>(url);
    if (!saved) throw error;
    // The error travels with the value so the UI can say why it shows saved data.
    return { value: saved.value, fromCache: true, savedAt: saved.savedAt, error };
  }
}

/** One page (1-based) of the list or of a search. */
export function fetchPage(
  query: FeedQuery,
  page: number,
  options: RequestOptions,
): Promise<Fetched<AirportPageBody>> {
  // The URL is the cache key, so the page size must stay fixed (PAGE_SIZE).
  return networkFirst(pageUrl(query, page), {
    ...options,
    // Only the plain list is saved; search results are too many and too varied.
    persist: isBrowseQuery(query),
    validate: isPageBody,
    describe: (body) =>
      `page ${body.pagination.page}/${body.pagination.totalPages}, ` +
      `${body.airports.length} of ${body.pagination.totalItems} airports`,
  });
}

/** One airport's full details; `value` is null when no airport has the code. */
export async function fetchDetail(
  code: string,
  options: RequestOptions,
): Promise<Fetched<Airport | null>> {
  try {
    const fetched = await networkFirst(detailUrl(code), {
      ...options,
      persist: true,
      validate: isDetailBody,
    });
    // Unwrap { airport } (the cache stores the body exactly as the API sent it).
    return { ...fetched, value: fetched.value.airport };
  } catch (error) {
    // 404 is an answer, not a failure: the code doesn't exist ("Airport not found").
    if (error instanceof AirportsError && error.status === 404) {
      return { value: null, fromCache: false, savedAt: Date.now(), error: null };
    }
    throw error;
  }
}
