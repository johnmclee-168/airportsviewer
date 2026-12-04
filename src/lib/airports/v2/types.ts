/**
 * Types of the v2 (paginated) airports API.
 *
 * `Raw*` types mirror what a v2 upstream sends (today the Express mock server).
 * The others are what the app's own /api/v2 routes send to the browser.
 */
import type { Airport } from "../types";
import type { Pagination } from "./query";

export type { AirportType, Paged, PageRequest, Pagination, SearchFilters } from "./query";

/** Upstream "simple list" item: the subset of RawAirport a list row needs. */
export interface RawAirportSummary {
  airportCode: string;
  airportName: string;
  city?: { cityCode?: string; cityName?: string };
  country?: { countryCode?: string; countryName?: string };
}

/** One row of the airport list: code, name, city and country. */
export type AirportSummary = Pick<Airport, "code" | "name" | "city" | "country">;

/** Body of GET /api/v2/airports and GET /api/v2/airports/search. */
export interface AirportPageBody {
  airports: AirportSummary[];
  pagination: Pagination;
}

/** Body of GET /api/v2/airports/[code]. */
export interface AirportDetailBody {
  airport: Airport;
}
