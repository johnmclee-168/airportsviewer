/**
 * v2 airports API rules: query-string parsing, pagination, filtering and search.
 *
 * This is the single definition of how the v2 API pages and searches airports.
 * Both sides of the API use it, so they can never disagree:
 * - the Express mock of the Qantas API (scripts/mock-api), which imports this file
 *   directly through Node's built-in TypeScript type stripping (no build step), and
 * - the Next.js /api/v2 routes, which use it to emulate v2 on top of the v1 data
 *   when no v2 upstream is configured.
 *
 * Constraints that keep it loadable by plain Node: no runtime imports, and only
 * erasable TypeScript syntax (no enums, namespaces or parameter properties).
 */

/** Page size used when the client does not ask for one. */
export const DEFAULT_PAGE_SIZE = 50;
/** Upper bound on pageSize, so one request can never ask for the whole dataset. */
export const MAX_PAGE_SIZE = 200;
/** Longest accepted free-text query. */
export const MAX_QUERY_LENGTH = 100;

export const AIRPORT_TYPES = ["international", "domestic", "regional"] as const;
export type AirportType = (typeof AIRPORT_TYPES)[number];

/** A 1-based page number and the number of items per page. */
export interface PageRequest {
  page: number;
  pageSize: number;
}

/** Pagination metadata returned with every v2 list response. */
export interface Pagination {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

/** One page of items plus its pagination metadata (the v2 upstream envelope). */
export interface Paged<T> {
  data: T[];
  pagination: Pagination;
}

/** Search text and optional filters; null means "no filter". */
export interface SearchFilters {
  q: string;
  /** ISO 3166-1 alpha-2 country code, upper case. */
  country: string | null;
  /** Qantas region code (AU, AS, EU, ...), upper case. */
  region: string | null;
  type: AirportType | null;
}

/**
 * The fields search and filtering look at. Adapters map either raw upstream
 * records (mock server) or normalised airports (Next.js) onto this shape.
 */
export interface SearchFields {
  code: string;
  name: string;
  city: string;
  countryCode: string;
  countryName: string;
  regionCode: string;
  international: boolean;
  domestic: boolean;
  regional: boolean;
}

/** Result of validating request parameters: the value, or a message for a 400 response. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Reads one query-string parameter. Wraps URLSearchParams or Express's req.query. */
export type ParamReader = (name: string) => string | undefined;

/** Parses an optional integer within [min, max]; undefined/empty gives the fallback, junk gives null. */
function parseInteger(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number | null {
  const text = raw?.trim();
  if (!text) return fallback;
  // Digits only: rejects "-1", "1.5", "2e3" and "0x10", which Number() would accept.
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value >= min && value <= max ? value : null;
}

/**
 * Validates `page` (default 1) and `pageSize` (default 50, at most 200).
 * There is deliberately no upper bound on `page`: a page past the end is a
 * valid request that returns no items (see paginate()).
 */
export function parsePageRequest(read: ParamReader): Parsed<PageRequest> {
  const page = parseInteger(read("page"), 1, 1, Number.MAX_SAFE_INTEGER);
  if (page === null) return { ok: false, error: "page must be a positive integer" };
  const pageSize = parseInteger(read("pageSize"), DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  if (pageSize === null) {
    return { ok: false, error: `pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}` };
  }
  return { ok: true, value: { page, pageSize } };
}

/** Type guard for the `type` filter values. */
export function isAirportType(value: string): value is AirportType {
  return (AIRPORT_TYPES as readonly string[]).includes(value);
}

/** Two-letter code, upper-cased; undefined/empty gives null, anything else gives false. */
function parseTwoLetterCode(raw: string | undefined): string | null | false {
  const text = raw?.trim();
  if (!text) return null;
  return /^[A-Za-z]{2}$/.test(text) ? text.toUpperCase() : false;
}

/** Validates the search parameters `q`, `country`, `region` and `type`. */
export function parseSearchFilters(read: ParamReader): Parsed<SearchFilters> {
  // Bounded so one request can't make the server fold and scan a huge needle.
  const q = (read("q") ?? "").trim();
  if (q.length > MAX_QUERY_LENGTH) {
    return { ok: false, error: `q must be at most ${MAX_QUERY_LENGTH} characters` };
  }
  const country = parseTwoLetterCode(read("country"));
  if (country === false) return { ok: false, error: "country must be a 2-letter ISO code" };
  const region = parseTwoLetterCode(read("region"));
  if (region === false) return { ok: false, error: "region must be a 2-letter region code" };
  // Case-insensitive ("Domestic" works); an empty value means no filter.
  const type = read("type")?.trim().toLowerCase() || null;
  if (type !== null && !isAirportType(type)) {
    return { ok: false, error: `type must be one of: ${AIRPORT_TYPES.join(", ")}` };
  }
  return { ok: true, value: { q, country, region, type } };
}

/**
 * Slices one page out of an ordered list (offset pagination). Pages past the end
 * are empty, not errors.
 *
 * Example: 7,189 airports, pageSize 50 -> totalPages 144;
 * page 144 holds items 7,150..7,188 (39 airports) and hasNextPage is false.
 *
 * Clients should rely on `hasNextPage` rather than comparing counts, so the rule
 * for "is there more?" lives in one place.
 */
export function paginate<T>(items: readonly T[], { page, pageSize }: PageRequest): Paged<T> {
  const totalItems = items.length;
  // An empty list has 0 pages, so page 1 of it is "past the end" and empty too.
  const totalPages = Math.ceil(totalItems / pageSize);
  // Page 1 starts at index 0; page N at (N - 1) * pageSize.
  const start = (page - 1) * pageSize;
  return {
    // slice() clamps to the array: a short last page or an empty page past the end.
    data: items.slice(start, start + pageSize),
    pagination: {
      page,
      pageSize,
      totalItems,
      totalPages,
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1,
    },
  };
}

/** Lower-cases and strips accents, so "Zürich" matches "zurich". */
export function foldText(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

/**
 * The listing order of every v2 endpoint: airport name, then code to break ties.
 * A total order matters for pagination: if two airports compared equal, their
 * order could differ between requests and an airport could jump between pages.
 */
export function byNameThenCode(
  a: { name: string; code: string },
  b: { name: string; code: string },
): number {
  return a.name.localeCompare(b.name) || a.code.localeCompare(b.code);
}

/** Search rank: 0 exact code, 1 name or city starts with the text, 2 every word found. */
export type MatchRank = 0 | 1 | 2;

/** One record of the index, with its search fields folded ahead of time. */
interface IndexedEntry<T> {
  item: T;
  fields: SearchFields;
  code: string;
  name: string;
  city: string;
  haystack: string;
}

/** A dataset prepared once for fast lookups: accents are folded ahead of time. */
export interface SearchIndex<T> {
  readonly size: number;
  /** Items matching the filters, best matches first, otherwise in input order. */
  search(filters: SearchFilters): T[];
  /** Looks an airport up by its code, case-insensitively. */
  find(code: string): T | undefined;
}

/**
 * How well an entry matches the folded search text, or null for no match.
 * `words` is the text split on spaces, so word order doesn't matter for rank 2.
 */
function rankEntry(
  entry: IndexedEntry<unknown>,
  needle: string,
  words: string[],
): MatchRank | null {
  if (entry.code === needle) return 0;
  if (entry.name.startsWith(needle) || entry.city.startsWith(needle)) return 1;
  return words.every((word) => entry.haystack.includes(word)) ? 2 : null;
}

/** True if the record passes every filter that is set (null filters pass everything). */
function matchesFilters(fields: SearchFields, filters: SearchFilters): boolean {
  if (filters.country && fields.countryCode.toUpperCase() !== filters.country) return false;
  if (filters.region && fields.regionCode.toUpperCase() !== filters.region) return false;
  if (filters.type && !fields[filters.type]) return false;
  return true;
}

/**
 * Builds a search index over `items`, which should already be in listing order
 * (see byNameThenCode). Folding every record once here keeps each search to a
 * single pass of plain string checks.
 */
export function createSearchIndex<T>(
  items: readonly T[],
  fieldsOf: (item: T) => SearchFields,
): SearchIndex<T> {
  const entries: IndexedEntry<T>[] = items.map((item) => {
    const fields = fieldsOf(item);
    const code = fields.code.toLowerCase();
    const name = foldText(fields.name);
    const city = foldText(fields.city);
    return {
      item,
      fields,
      code,
      name,
      city,
      haystack: `${code} ${name} ${city} ${foldText(fields.countryName)}`,
    };
  });
  // Codes are unique in the data, so a Map gives O(1) detail lookups.
  const byCode = new Map(entries.map((entry) => [entry.code, entry.item]));

  return {
    size: entries.length,
    /**
     * One pass over the index: apply the filters, rank text matches, then sort by
     * rank. The result is the full ordered match list; paginate() cuts the page.
     */
    search(filters) {
      const needle = foldText(filters.q);
      const words = needle.split(/\s+/).filter(Boolean);
      const matches: { item: T; rank: MatchRank; position: number }[] = [];
      entries.forEach((entry, position) => {
        if (!matchesFilters(entry.fields, filters)) return;
        // Filters only (no text): everything that passes, in listing order.
        const rank = needle ? rankEntry(entry, needle, words) : 2;
        if (rank !== null) matches.push({ item: entry.item, rank, position });
      });
      // Stable: equal ranks keep the input (name) order.
      matches.sort((a, b) => a.rank - b.rank || a.position - b.position);
      return matches.map((match) => match.item);
    },
    /** Detail lookup by code; codes are indexed lower-case. */
    find(code) {
      return byCode.get(code.trim().toLowerCase());
    },
  };
}

/** Builds a query string for a v2 request, leaving out empty values. */
export function toQueryString(params: Record<string, string | number | null | undefined>): string {
  // URLSearchParams handles encoding ("new york" -> "new+york").
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}
