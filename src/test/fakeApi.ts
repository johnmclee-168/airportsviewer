/**
 * Test helpers for the v2 client side: an in-memory stand-in for the /api/v2
 * routes built on the real paging and search rules (query.ts), plus small
 * builders for Fetched results and generated airports.
 */
import type { FeedQuery, Fetched } from "@/lib/airports/v2/client";
import { isBrowseQuery } from "@/lib/airports/v2/client";
import { summarize } from "@/lib/airports/v2/normalize";
import { createSearchIndex, paginate } from "@/lib/airports/v2/query";
import type { AirportPageBody, AirportSummary } from "@/lib/airports/v2/types";
import type { Airport } from "@/lib/airports/types";
import { airports as fixtureAirports } from "./fixtures";

/** A network response (not from the offline cache). */
export function fresh<T>(value: T, savedAt = Date.now()): Fetched<T> {
  return { value, fromCache: false, savedAt, error: null };
}

/** `count` copies of a fixture airport with codes A000, A001, ... in name order. */
export function manyAirports(count: number, base: Airport = fixtureAirports[0]): Airport[] {
  return Array.from({ length: count }, (_, i) => {
    const id = String(i).padStart(3, "0");
    return { ...base, code: `A${id}`, name: `Airport ${id}` };
  });
}

export function pageBody(items: AirportSummary[], page: number, pageSize: number): AirportPageBody {
  const { data, pagination } = paginate(items, { page, pageSize });
  return { airports: data, pagination };
}

type PageArgs = [query: FeedQuery, page: number, signal?: AbortSignal];

export interface FakeApi {
  loadPage: jest.Mock<Promise<Fetched<AirportPageBody>>, PageArgs>;
  loadDetail: jest.Mock<Promise<Fetched<Airport | null>>, [code: string]>;
}

/**
 * Serves `airports` (already in name order) like the /api/v2 routes would,
 * with `pageSize` items per page. Both loaders are jest mocks, so tests can
 * count calls or override single responses.
 */
export function fakeApi(airports: Airport[] = fixtureAirports, pageSize = 50): FakeApi {
  const index = createSearchIndex(airports, (airport) => ({
    code: airport.code,
    name: airport.name,
    city: airport.city.name,
    countryCode: airport.country.code,
    countryName: airport.country.name,
    regionCode: airport.region.code,
    international: airport.international,
    domestic: airport.domestic,
    regional: airport.regional,
  }));
  return {
    loadPage: jest.fn<Promise<Fetched<AirportPageBody>>, PageArgs>(async (query, page) => {
      const matches = isBrowseQuery(query) ? airports : index.search({ ...query, country: null });
      return fresh(pageBody(matches.map(summarize), page, pageSize));
    }),
    loadDetail: jest.fn<Promise<Fetched<Airport | null>>, [code: string]>(async (code) =>
      fresh(index.find(code) ?? null),
    ),
  };
}
