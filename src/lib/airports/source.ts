/**
 * Server-side airport data source used by the /api/airports route handler.
 *
 * Selects where airports come from via the AIRPORTS_SOURCE env var:
 * - "live" (default): the real Qantas endpoint, memoised in memory for CACHE_TTL_MS.
 *   Concurrent requests share one in-flight upstream fetch (no cache stampede on
 *   a cold or expired cache), and an expired list is still served if the refresh
 *   fails. See doc/server-cache-stampede.md.
 * - "mock": the local snapshot in mocks/airports.json (see `npm run mock:refresh`)
 *
 * AIRPORTS_MOCK_DELAY_MS adds artificial latency (handy for checking the loader).
 * AIRPORTS_SIMULATE_FAILURE=1 makes every request fail with a 503 (to exercise
 * the API-failure UI without touching the network).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeAirports } from "./normalize";
import type { Airport, RawAirport } from "./types";

export const QANTAS_AIRPORTS_URL = "https://api.qantas.com/flight/refData/airport";
const CACHE_TTL_MS = 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 15_000;

export type AirportSource = "live" | "mock";

/** Environment variables (AIRPORTS_*) the data source reads. */
export type SourceEnv = Record<string, string | undefined>;

export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

/** Last successful upstream result, kept past expiry as a fallback. */
let memo: { airports: Airport[]; expiresAt: number } | null = null;
/**
 * The upstream fetch currently running, if any. Every caller that finds the memo
 * empty or expired awaits this same promise instead of starting its own fetch
 * (single-flight). Cleared when it settles, so a failure is not cached and the
 * next request retries.
 */
let inflight: Promise<Airport[]> | null = null;

export function resolveSource(env: SourceEnv = process.env): AirportSource {
  return env.AIRPORTS_SOURCE === "mock" ? "mock" : "live";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadMock(): Promise<RawAirport[]> {
  const file = path.join(process.cwd(), "mocks", "airports.json");
  return JSON.parse(await readFile(file, "utf8")) as RawAirport[];
}

async function loadLive(): Promise<RawAirport[]> {
  let response: Response;
  try {
    response = await fetch(QANTAS_AIRPORTS_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (cause) {
    throw new UpstreamError(`Could not reach the airports service: ${String(cause)}`);
  }
  if (!response.ok) {
    throw new UpstreamError(`Airports service responded with ${response.status}`, response.status);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!Array.isArray(body)) {
    throw new UpstreamError("Airports service returned an unexpected payload");
  }
  return body as RawAirport[];
}

/** Fetch, normalise and memoise the upstream list, sharing one fetch between callers. */
function refreshLive(): Promise<Airport[]> {
  inflight ??= loadLive()
    .then((raw) => {
      const airports = normalizeAirports(raw);
      memo = { airports, expiresAt: Date.now() + CACHE_TTL_MS };
      return airports;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function getAirports(env: SourceEnv = process.env): Promise<Airport[]> {
  const source = resolveSource(env);
  const mockDelay = Number(env.AIRPORTS_MOCK_DELAY_MS ?? 0);
  if (mockDelay > 0) await delay(mockDelay);
  if (env.AIRPORTS_SIMULATE_FAILURE === "1") {
    throw new UpstreamError("Simulated failure (AIRPORTS_SIMULATE_FAILURE=1)", 503);
  }

  if (source === "mock") return normalizeAirports(await loadMock());

  if (memo && memo.expiresAt > Date.now()) return memo.airports;

  const stale = memo;
  try {
    return await refreshLive();
  } catch (error) {
    // Airport reference data changes rarely: an expired list beats a 502.
    if (stale) {
      console.warn("[airports] refresh failed; serving the expired list", error);
      return stale.airports;
    }
    throw error;
  }
}

/** Test helper: forget the in-memory upstream cache and any in-flight fetch. */
export function resetAirportsMemo(): void {
  memo = null;
  inflight = null;
}
