/**
 * AirportDetails: full airport records fetched one at a time from
 * GET /api/v2/airports/[code], kept in memory for the session.
 *
 * - load(code) de-duplicates: callers asking for the same airport share one
 *   request, and loaded airports (or "missing" codes) are never fetched again.
 * - prefetch(code) starts a load early (the list calls it when a row is hovered,
 *   focused or pressed), so the detail page usually opens with data in hand.
 * - Entries are immutable and replaced on change, so a component can subscribe
 *   to one code with useSyncExternalStore(subscribe, () => peek(code)).
 * - Failures are stored, not thrown; load() retries them, and forgetFailures()
 *   (called when the browser comes back online) clears them.
 */
import type { Airport } from "../types";
import { toAirportsError, type AirportsError } from "../client";
import type { Fetched } from "./client";

export type DetailLoader = (code: string) => Promise<Fetched<Airport | null>>;

export type DetailEntry =
  | { status: "loading" }
  | {
      status: "ready";
      airport: Airport;
      /** Set when the airport came from the offline cache. */
      stale: { savedAt: number; reason: AirportsError | null } | null;
    }
  | { status: "missing" }
  | { status: "error"; error: AirportsError };

const LOADING: DetailEntry = { status: "loading" };

export class AirportDetails {
  private readonly entries = new Map<string, DetailEntry>();
  private readonly inFlight = new Map<string, Promise<DetailEntry>>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly loader: DetailLoader) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The current entry for a code (case-insensitive), without loading anything. */
  peek(code: string): DetailEntry | undefined {
    return this.entries.get(normalize(code));
  }

  /** Loads a code unless it is already loaded, missing or loading; retries failures. */
  load(code: string): Promise<DetailEntry> {
    const key = normalize(code);
    // Someone (e.g. a hover prefetch) already asked: share that request.
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    // Ready and missing are final for the session; only failures are retried.
    const entry = this.entries.get(key);
    if (entry && entry.status !== "error") return Promise.resolve(entry);

    // Publish "loading" first so the detail screen can show its placeholder.
    this.set(key, LOADING);
    const request = this.loader(key)
      // Turn every outcome into an entry; nothing is thrown to callers.
      .then(
        (result): DetailEntry =>
          result.value
            ? {
                status: "ready",
                airport: result.value,
                stale: result.fromCache ? { savedAt: result.savedAt, reason: result.error } : null,
              }
            : { status: "missing" },
        (error: unknown): DetailEntry => ({ status: "error", error: toAirportsError(error) }),
      )
      .then((settled) => {
        // Clear the in-flight marker before publishing, so a listener that calls
        // load() again (e.g. a retry) starts a new request instead of reusing this one.
        this.inFlight.delete(key);
        this.set(key, settled);
        return settled;
      });
    this.inFlight.set(key, request);
    return request;
  }

  /** Starts loading in the background; the result is picked up by later peek()/load(). */
  prefetch(code: string): void {
    void this.load(code);
  }

  /** Drops failed entries so the next view retries them (e.g. back online). */
  forgetFailures(): void {
    let changed = false;
    for (const [key, entry] of this.entries) {
      if (entry.status === "error") {
        this.entries.delete(key);
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  /** Stores a new (immutable) entry and tells subscribers. */
  private set(key: string, entry: DetailEntry): void {
    this.entries.set(key, entry);
    this.notify();
  }

  /** Calls every subscriber; each re-reads its own code with peek(). */
  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** One key per airport whatever the casing or spacing in the URL ("syd" -> "SYD"). */
function normalize(code: string): string {
  return code.trim().toUpperCase();
}
