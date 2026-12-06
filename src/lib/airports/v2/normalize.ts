/**
 * Normalisers and validators for v2 payloads.
 *
 * - normalizeSummary() turns an upstream list item into the AirportSummary the
 *   list screen renders, with the same fallbacks as normalizeAirport() (a missing
 *   city name falls back to the airport name).
 * - summarize() trims a full Airport down to a summary (used when v2 is emulated
 *   on top of the full v1 data).
 * - isPagination()/isPaged() check an upstream envelope before it is trusted.
 */
import type { Airport } from "../types";
import type { AirportSummary, Paged, Pagination, RawAirportSummary } from "./types";

export function normalizeSummary(raw: RawAirportSummary): AirportSummary {
  return {
    code: raw.airportCode,
    name: raw.airportName,
    city: {
      code: raw.city?.cityCode ?? raw.airportCode,
      name: raw.city?.cityName ?? raw.airportName,
    },
    country: { code: raw.country?.countryCode ?? "", name: raw.country?.countryName ?? "" },
  };
}

export function summarize({ code, name, city, country }: Airport): AirportSummary {
  return { code, name, city, country };
}

const PAGINATION_NUMBERS = ["page", "pageSize", "totalItems", "totalPages"] as const;

export function isPagination(value: unknown): value is Pagination {
  const candidate = value as Record<string, unknown> | null;
  return Boolean(
    candidate &&
    PAGINATION_NUMBERS.every((key) => Number.isInteger(candidate[key])) &&
    typeof candidate.hasNextPage === "boolean" &&
    typeof candidate.hasPreviousPage === "boolean",
  );
}

/** A `{ data: [...], pagination }` envelope whose items all have an airport code. */
export function isPaged<T extends { airportCode: string }>(value: unknown): value is Paged<T> {
  const candidate = value as { data?: unknown; pagination?: unknown } | null;
  return Boolean(
    candidate &&
    Array.isArray(candidate.data) &&
    candidate.data.every((item) => typeof item?.airportCode === "string") &&
    isPagination(candidate.pagination),
  );
}
