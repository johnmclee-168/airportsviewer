"use client";
/**
 * AirportFilters
 * Filter controls under the search box: airport type chips (All, International,
 * Domestic, Regional) and a region picker. Choosing either runs a server-side
 * search (GET /api/v2/airports/search?type=&region=), paginated like the list,
 * and combines with any search text. The chips are native radio buttons styled
 * as pills, so keyboard and screen reader support come for free.
 */
import type { AirportFilters as Filters } from "@/context/AirportsProvider";
import type { AirportType } from "@/lib/airports/v2/types";

const TYPES: { value: AirportType | null; label: string }[] = [
  { value: null, label: "All" },
  { value: "international", label: "International" },
  { value: "domestic", label: "Domestic" },
  { value: "regional", label: "Regional" },
];

/** Qantas region codes used by the API's `region.regionCode` field. */
export const REGIONS = [
  { code: "AU", name: "Australia" },
  { code: "SP", name: "South Pacific" },
  { code: "AS", name: "Asia" },
  { code: "ME", name: "Middle East" },
  { code: "EU", name: "Europe" },
  { code: "AF", name: "Africa" },
  { code: "AM", name: "Americas" },
] as const;

export interface AirportFiltersProps {
  value: Filters;
  onChange: (value: Filters) => void;
}

export function AirportFilters({ value, onChange }: AirportFiltersProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <fieldset className="flex flex-wrap gap-1.5">
        <legend className="sr-only">Airport type</legend>
        {TYPES.map((option) => (
          <label
            key={option.label}
            className="cursor-pointer rounded-full border border-border bg-surface px-3 py-1.5 text-sm font-medium text-muted transition-colors select-none hover:text-foreground has-checked:border-brand has-checked:bg-brand has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand"
          >
            <input
              type="radio"
              name="airport-type"
              className="sr-only"
              checked={value.type === option.value}
              onChange={() => onChange({ ...value, type: option.value })}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
      <label htmlFor="region-filter" className="sr-only">
        Region
      </label>
      <select
        id="region-filter"
        value={value.region ?? ""}
        onChange={(event) => onChange({ ...value, region: event.target.value || null })}
        className="ml-auto h-9 rounded-full border border-border bg-surface px-3 text-sm font-medium focus:border-brand focus:ring-2 focus:ring-brand/20 focus:outline-none"
      >
        <option value="">All regions</option>
        {REGIONS.map((region) => (
          <option key={region.code} value={region.code}>
            {region.name}
          </option>
        ))}
      </select>
    </div>
  );
}
