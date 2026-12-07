"use client";
/**
 * AirportList
 * The master screen. Reads airports from AirportsProvider and renders a
 * searchable list of AirportListItem rows. With ~7,000 airports the list is
 * virtualised (useWindowedRows): only the rows near the viewport are mounted,
 * so the cost of showing it doesn't depend on its length. Tapping a row opens
 * its detail page and marks it as selected; the selection is highlighted and
 * scrolled back into view (centred, before first paint) when the user returns,
 * including after a deep link to an airport far down the list.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useWindowedRows } from "@/hooks/useWindowedRows";
import { useAirports } from "@/context/AirportsProvider";
import { filterAirports } from "@/lib/airports/filter";
import type { Airport } from "@/lib/airports/types";
import { AirportListItem, ROW_HEIGHT_REM } from "./AirportListItem";
import { ErrorState } from "./ErrorState";
import { LoadingScreen } from "./LoadingScreen";
import { SearchBox } from "./SearchBox";

const STAGGERED_ROWS = 12;
const STAGGER_STEP_MS = 25;
/** How long rows mounted after the list appears still get the entrance animation. */
export const ENTRANCE_MS = 700;

/** The first dozen visible rows cascade in; the rest appear at once. */
function staggerDelay(positionOnScreen: number): number {
  return positionOnScreen < STAGGERED_ROWS ? positionOnScreen * STAGGER_STEP_MS : 0;
}

export function AirportList() {
  const { status, airports, error, reload, selectedCode, selectAirport, query, setQuery } =
    useAirports();
  const deferredQuery = useDeferredValue(query);
  const results = useMemo(() => filterAirports(airports, deferredQuery), [airports, deferredQuery]);

  const handleSelect = useCallback(
    (airport: Airport) => selectAirport(airport.code),
    [selectAirport],
  );

  if (status === "loading") {
    return <LoadingScreen />;
  }

  if (status === "error" && error) {
    return <ErrorState error={error} onRetry={reload} />;
  }

  return (
    <section aria-labelledby="airports-heading" className="flex animate-fade-in flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h1 id="airports-heading" className="text-2xl font-semibold tracking-tight">
          Airports
        </h1>
        <p className="text-sm text-muted" aria-live="polite">
          {deferredQuery.trim()
            ? `${results.length.toLocaleString()} of ${airports.length.toLocaleString()}`
            : `${airports.length.toLocaleString()} airports`}
        </p>
      </div>
      <SearchBox value={query} onChange={setQuery} />
      {results.length === 0 ? (
        <p className="rounded-2xl border border-border bg-surface px-4 py-10 text-center text-muted">
          No airports match “{deferredQuery.trim()}”.
        </p>
      ) : (
        <AirportResults
          key={deferredQuery}
          results={results}
          selectedCode={selectedCode}
          onSelect={handleSelect}
        />
      )}
    </section>
  );
}

interface AirportResultsProps {
  results: Airport[];
  selectedCode: string | null;
  onSelect: (airport: Airport) => void;
}

/**
 * Virtualised rendering of the filtered results: only rows near the viewport
 * are mounted. Remounted (via key) when the query changes.
 */
function AirportResults({ results, selectedCode, onSelect }: AirportResultsProps) {
  const listRef = useRef<HTMLUListElement>(null);
  // Index of the remembered selection at mount, to scroll it back into view.
  const [restoreIndex] = useState(() =>
    selectedCode ? results.findIndex((a) => a.code === selectedCode) : -1,
  );
  const { start, end } = useWindowedRows({
    count: results.length,
    rowHeightRem: ROW_HEIGHT_REM,
    listRef,
    scrollToIndex: restoreIndex,
  });

  // Rows cascade in when the list first appears; rows that scroll into view later don't.
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const id = setTimeout(() => setEntering(false), ENTRANCE_MS);
    return () => clearTimeout(id);
  }, []);

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">
      <ul
        ref={listRef}
        aria-label="Airports"
        className="relative"
        style={{ height: `${results.length * ROW_HEIGHT_REM}rem` }}
      >
        {results.slice(start, end).map((airport, offset) => (
          <AirportListItem
            key={airport.code}
            airport={airport}
            index={start + offset}
            setSize={results.length}
            selected={airport.code === selectedCode}
            onSelect={onSelect}
            animateIn={entering}
            enterDelayMs={entering ? staggerDelay(offset) : 0}
          />
        ))}
      </ul>
    </div>
  );
}
