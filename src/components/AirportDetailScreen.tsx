"use client";
/**
 * AirportDetailScreen
 * Container for the /airports/[code] page. Loads the airport from the v2 detail
 * API (GET /api/v2/airports/[code]) through the shared AirportDetails store and
 * handles every state:
 * - loaded: the full AirportDetail view (usually instant: the list prefetches
 *   details on hover/press, and loaded airports are kept for the session);
 * - loading: the list summary's header with skeleton cards, or a loader for a
 *   deep link to an airport the list hasn't loaded;
 * - failed: the summary header with a retry, or the full error state;
 * - unknown code: a not-found message.
 * "Back" uses browser history when the user came from the list (preserving
 * scroll, search and loaded pages), otherwise it navigates to "/".
 */
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { useAirports } from "@/context/AirportsProvider";
import { useAirportDetail } from "@/hooks/useAirportFeed";
import { useHydrated } from "@/hooks/useHydrated";
import { AirportDetail } from "./AirportDetail";
import { AirportDetailPlaceholder } from "./AirportDetailPlaceholder";
import { ErrorState } from "./ErrorState";
import { LoadingScreen } from "./LoadingScreen";

export function AirportDetailScreen() {
  const params = useParams<{ code: string }>();
  const code = decodeURIComponent(params.code ?? "").toUpperCase();
  const router = useRouter();
  const { details, findSummary, selectedCode, selectAirport } = useAirports();
  const cameFromList = useRef(selectedCode === code);
  const entry = useAirportDetail(details, code);
  // Summaries are client-only and may arrive mid-hydration: leave them out of the
  // hydration render so it matches the server's loader.
  const hydrated = useHydrated();
  const summary = hydrated ? findSummary(code) : undefined;

  // Keep the list highlight in sync, including for deep links.
  useEffect(() => {
    if (selectedCode !== code) selectAirport(code);
    // Only when the code in the URL changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const goBack = useCallback(() => {
    if (cameFromList.current) router.back();
    else router.push("/");
  }, [router]);
  const toList = useCallback(() => router.push("/"), [router]);
  const retry = useCallback(() => void details.load(code), [details, code]);

  if (entry?.status === "ready") return <AirportDetail airport={entry.airport} onBack={goBack} />;

  if (entry?.status === "missing") {
    return (
      <div className="flex animate-fade-in-up flex-col items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-12 text-center">
        <h1 className="text-xl font-semibold">Airport not found</h1>
        <p className="text-muted">We couldn’t find an airport with the code “{code}”.</p>
        <button
          type="button"
          onClick={toList}
          className="mt-2 rounded-xl bg-foreground px-5 py-3 font-medium text-background"
        >
          Back to airports
        </button>
      </div>
    );
  }

  if (entry?.status === "error") {
    if (summary) {
      return (
        <AirportDetailPlaceholder
          summary={summary}
          onBack={goBack}
          error={entry.error}
          onRetry={retry}
        />
      );
    }
    return (
      <ErrorState error={entry.error} onRetry={retry}>
        <button
          type="button"
          onClick={toList}
          className="h-11 rounded-xl border border-border px-6 font-medium hover:bg-background"
        >
          All airports
        </button>
      </ErrorState>
    );
  }

  if (summary) return <AirportDetailPlaceholder summary={summary} onBack={goBack} />;
  return <LoadingScreen label="Loading airport…" skeletonRows={0} />;
}
