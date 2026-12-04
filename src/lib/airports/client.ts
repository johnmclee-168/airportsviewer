/**
 * Browser-side fetcher for the app's own /api routes (v1 and v2).
 *
 * Every failure is converted into an `AirportsError` with a `kind`, so the UI
 * can show a specific, human-friendly message (offline vs. timeout vs. server
 * error) instead of a raw exception.
 *
 * Each request is logged to the browser console with its status, duration and
 * the server's data source (the X-Airports-Source header), e.g.
 *   [airports] GET /api/airports -> 200 in 412ms, 7189 airports
 *              (source: live https://api.qantas.com/flight/refData/airport)
 * The browser itself never calls the Qantas API; the server route does.
 */
import type { Airport } from "./types";

export const AIRPORTS_ENDPOINT = "/api/airports";
export const REQUEST_TIMEOUT_MS = 20_000;

export type AirportsErrorKind = "offline" | "timeout" | "network" | "server" | "invalid";

const FRIENDLY_MESSAGES: Record<AirportsErrorKind, { title: string; message: string }> = {
  offline: {
    title: "You're offline",
    message: "Check your internet connection. We'll try again as soon as you're back online.",
  },
  timeout: {
    title: "This is taking too long",
    message: "The airports service didn't respond in time. Please try again.",
  },
  network: {
    title: "Can't reach the server",
    message: "We couldn't connect to load airports. Please check your connection and try again.",
  },
  server: {
    title: "Airports are unavailable",
    message: "The airports service is having trouble right now. Please try again shortly.",
  },
  invalid: {
    title: "Something went wrong",
    message: "We received an unexpected response while loading airports. Please try again.",
  },
};

export class AirportsError extends Error {
  readonly title: string;

  constructor(
    readonly kind: AirportsErrorKind,
    /** Technical detail, useful for support/debugging. */
    readonly detail?: string,
    readonly status?: number,
  ) {
    super(FRIENDLY_MESSAGES[kind].message);
    this.name = "AirportsError";
    this.title = FRIENDLY_MESSAGES[kind].title;
  }
}

/** Header the /api/airports route sets to name its data source (see describeSource). */
export const SOURCE_HEADER = "X-Airports-Source";

/** Console logging for each request; silent under Jest to keep test output clean. */
function log(level: "info" | "warn", message: string): void {
  if (process.env.NODE_ENV === "test") return;
  console[level](`[airports] ${message}`);
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export interface RequestJsonOptions<T> {
  /** Caller cancellation; a caller abort is rethrown untouched (not an AirportsError). */
  signal?: AbortSignal;
  /** Checks the body's shape; a failed check becomes an "invalid" AirportsError. */
  validate: (body: unknown) => body is T;
  /** Short description of a good body for the console log, e.g. "50 airports". */
  describe?: (body: T) => string;
}

/**
 * GETs JSON from one of the app's own API routes. Every failure becomes an
 * AirportsError: offline (checked before calling the network), timeout after
 * REQUEST_TIMEOUT_MS, network, server (non-2xx, with the API's `error` message
 * and the HTTP status) or invalid (unexpected body).
 */
export async function requestJson<T>(url: string, options: RequestJsonOptions<T>): Promise<T> {
  const { signal, validate, describe } = options;
  if (isOffline()) throw new AirportsError("offline");

  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  const started = performance.now();
  const elapsed = () => `${Math.round(performance.now() - started)}ms`;
  log("info", `GET ${url} started`);

  let response: Response;
  try {
    response = await fetch(url, {
      signal: combined,
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    log("warn", `GET ${url} failed after ${elapsed()}: ${String(error)}`);
    // A caller-initiated abort is not an error the UI should report.
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw new AirportsError("timeout");
    if (isOffline()) throw new AirportsError("offline");
    throw new AirportsError("network", error instanceof Error ? error.message : String(error));
  }

  // Optional chaining: logging must never break loading, even with a minimal Response.
  const source = `(source: ${response.headers?.get(SOURCE_HEADER) ?? "unknown"})`;

  if (!response.ok) {
    log("warn", `GET ${url} -> ${response.status} in ${elapsed()} ${source}`);
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new AirportsError(
      "server",
      body?.error ?? `HTTP ${response.status} ${response.statusText}`.trim(),
      response.status,
    );
  }

  const body: unknown = await response.json().catch(() => null);
  if (!validate(body)) {
    log("warn", `GET ${url} -> invalid payload in ${elapsed()} ${source}`);
    throw new AirportsError("invalid", "Response did not have the expected shape");
  }
  const summary = describe ? `, ${describe(body)}` : "";
  log("info", `GET ${url} -> ${response.status} in ${elapsed()}${summary} ${source}`);
  return body;
}

function hasAirportsArray(body: unknown): body is { airports: Airport[] } {
  return Array.isArray((body as { airports?: unknown } | null)?.airports);
}

/** v1: the whole airport list from GET /api/airports. */
export async function fetchAirports(signal?: AbortSignal): Promise<Airport[]> {
  const body = await requestJson(AIRPORTS_ENDPOINT, {
    signal,
    validate: hasAirportsArray,
    describe: (b) => `${b.airports.length} airports`,
  });
  return body.airports;
}

/** Normalises any thrown value into an AirportsError for display. */
export function toAirportsError(error: unknown): AirportsError {
  if (error instanceof AirportsError) return error;
  return new AirportsError("invalid", error instanceof Error ? error.message : String(error));
}
