/**
 * v2 endpoints of the mock Qantas airports API: paginated lists, search with
 * filters, and single-airport detail. Mounted at /v2/flight/refData/airport.
 *
 *   GET /v2/flight/refData/airport          Full records (v1 shape), paginated
 *   GET /v2/flight/refData/airport/list     Simple list: code, name, city, country
 *   GET /v2/flight/refData/airport/search   Simple list filtered by q, country, region, type
 *   GET /v2/flight/refData/airport/:code    One full record, or 404
 *
 * Lists take ?page= (1-based, default 1) and ?pageSize= (default 50, max 200) and
 * answer { data: [...], pagination: { page, pageSize, totalItems, totalPages,
 * hasNextPage, hasPreviousPage } }, ordered by airport name then code. Search
 * results put an exact code match first, then name/city prefixes.
 *
 * The paging and search rules are imported from src/lib/airports/v2/query.ts, the
 * same module the Next.js /api/v2 routes use, through Node's TypeScript type
 * stripping. Like v1, every route honours ?dataset= and ?delay= overrides and the
 * X-Mock-Dataset header; invalid parameters answer 400 straight away.
 */
import { Router } from "express";
import { paginate, parsePageRequest, parseSearchFilters } from "../../src/lib/airports/v2/query.ts";
import { toSummary } from "./datasets.mjs";
import { queryReader, sendAfterDelay } from "./respond.mjs";

export const V2_AIRPORTS_PATH = "/v2/flight/refData/airport";

/**
 * @param {object} options
 * @param {Record<string, import("./datasets.mjs").Dataset>} options.datasets
 * @param {(req: object, res: object) => ({delayMs: number, dataset: string} | null)} options.requestOptions
 *   Resolves ?dataset=&delay=, or answers 400 itself and returns null.
 */
export function createV2Router({ datasets, requestOptions }) {
  const router = Router();

  /**
   * Turns a handler that returns { status?, body } (or { error } for a 400)
   * into an Express route with the mock's delay and dataset header.
   */
  const route = (handler) => (req, res) => {
    // ?dataset= and ?delay= (or the current defaults); a bad value has already answered 400.
    const options = requestOptions(req, res);
    if (!options) return;
    // Handlers are synchronous: the datasets are in memory and pre-indexed.
    const result = handler(req, datasets[options.dataset]);
    // Validation errors answer at once; only real answers wait for the simulated delay.
    if (result.error) {
      res.status(400).json({ error: result.error });
      return;
    }
    sendAfterDelay(res, options.delayMs, () => {
      res.set("X-Mock-Dataset", options.dataset);
      res.status(result.status ?? 200).json(result.body);
    });
  };

  /** Validates ?page=&pageSize=, then pages through `items` (mapping only that page). */
  const pageOf = (req, items, map = (item) => item) => {
    // Same rules as the app's routes: page >= 1, 1 <= pageSize <= 200, defaults 1 and 50.
    const request = parsePageRequest(queryReader(req.query));
    if (!request.ok) return { error: request.error };
    // `items` is already in name order, so a page is a plain slice.
    const { data, pagination } = paginate(items, request.value);
    // Map after slicing: e.g. search builds summaries for 50 records, not every match.
    return { body: { data: data.map(map), pagination } };
  };

  // Full list: complete Qantas records (~550 B each), paginated.
  router.get(
    "/",
    route((req, dataset) => pageOf(req, dataset.records)),
  );

  // Simple list: summaries prepared at start-up (~150 B each), paginated.
  router.get(
    "/list",
    route((req, dataset) => pageOf(req, dataset.summaries)),
  );

  // Search: filter and rank the whole dataset, then page the ordered matches.
  router.get(
    "/search",
    route((req, dataset) => {
      const filters = parseSearchFilters(queryReader(req.query));
      if (!filters.ok) return { error: filters.error };
      return pageOf(req, dataset.index.search(filters.value), toSummary);
    }),
  );

  // Registered after /list and /search, so those names are never read as codes.
  router.get(
    "/:code",
    route((req, dataset) => {
      // Case-insensitive lookup in the index's code Map.
      const airport = dataset.index.find(req.params.code);
      return airport
        ? { body: airport }
        : { status: 404, body: { error: `No airport with code "${req.params.code}"` } };
    }),
  );

  return router;
}
