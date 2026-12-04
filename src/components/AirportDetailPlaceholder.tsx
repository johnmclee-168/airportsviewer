"use client";
/**
 * AirportDetailPlaceholder
 * The detail page before (or without) the airport's full record. The list
 * already knows the code, name, city and country, so the page shows that header
 * immediately instead of a blank loader:
 * - while GET /api/v2/airports/[code] is in flight: skeleton cards;
 * - if it failed (e.g. offline and never saved): a message in place of the
 *   cards, with a retry. The header and the way back to the list still work.
 */
import type { AirportsError } from "@/lib/airports/client";
import type { AirportSummary } from "@/lib/airports/v2/types";
import { AirportHero, BackLink } from "./AirportDetail";

export interface AirportDetailPlaceholderProps {
  summary: AirportSummary;
  onBack: () => void;
  /** Set when loading the details failed; otherwise the details are loading. */
  error?: AirportsError | null;
  onRetry?: () => void;
}

export function AirportDetailPlaceholder({
  summary,
  onBack,
  error = null,
  onRetry,
}: AirportDetailPlaceholderProps) {
  const offline = error?.kind === "offline";
  return (
    <article
      aria-labelledby="airport-name"
      aria-busy={!error}
      className="flex animate-slide-in-right flex-col gap-4"
    >
      <BackLink onBack={onBack} />
      <AirportHero airport={summary} />
      {error ? (
        <div
          role="alert"
          className="flex flex-col items-center gap-2 rounded-2xl border border-border bg-surface px-5 py-8 text-center shadow-sm"
        >
          <h2 className="text-lg font-semibold">
            {offline ? "Details aren’t saved for offline use" : error.title}
          </h2>
          <p className="max-w-sm text-muted">
            {offline
              ? "Reconnect to see this airport’s currency, timezone and location."
              : error.message}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 h-11 rounded-xl bg-brand px-6 font-medium text-white shadow-sm hover:bg-brand-strong"
          >
            Try again
          </button>
        </div>
      ) : (
        <div
          role="status"
          aria-label="Loading airport details"
          className="grid gap-4 sm:grid-cols-2"
        >
          {["Currency", "Timezone", "Location"].map((title, index) => (
            <div
              key={title}
              className={`rounded-2xl border border-border bg-surface p-5 shadow-sm ${index === 2 ? "sm:col-span-2" : ""}`}
            >
              <p className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">
                {title}
              </p>
              <div className="skeleton h-8 w-1/2" />
              <div className="skeleton mt-2 h-4 w-2/3" />
            </div>
          ))}
        </div>
      )}
      <button
        type="button"
        onClick={onBack}
        className="mt-2 h-12 w-full rounded-xl bg-foreground font-medium text-background shadow-sm sm:mx-auto sm:w-64"
      >
        Back to airports
      </button>
    </article>
  );
}
