/**
 * Server-side airport data source used by the /api/airports route handler.
 *
 * Selects where airports come from via the AIRPORTS_SOURCE env var:
 * - "live" (default): the real Qantas endpoint, memoised in memory for CACHE_TTL_MS
 * - "mock": the local snapshot in mocks/airports.json (see `npm run mock:refresh`),
 *   also memoised, because the v2 routes page through it on every request
 *
 * The v2 routes (src/lib/airports/v2/source.ts) build on getAirports() when no
 * v2 upstream is configured.
 *
 * AIRPORTS_MOCK_DELAY_MS adds artificial latency (handy for checking the loader).
 * AIRPORTS_SIMULATE_FAILURE=1 makes every request fail with a 503 (to exercise
 * the API-failure UI without touching the network).
 * AIRPORTS_UPSTREAM_URL replaces the Qantas endpoint for the "live" source, e.g. the
 * local Express mock (`npm run mock:server`). Responses from a custom upstream are
 * not memoised, so every request sees its configured response time.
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

/** Normalised airports per source, so repeated requests skip the fetch/parse. */
const memo = new Map<AirportSource, { airports: Airport[]; expiresAt: number }>();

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

/** The upstream airports URL: AIRPORTS_UPSTREAM_URL if set, otherwise the Qantas API. */
export function resolveUpstreamUrl(env: SourceEnv = process.env): string {
  return env.AIRPORTS_UPSTREAM_URL?.trim() || QANTAS_AIRPORTS_URL;
}

/**
 * Human-readable description of the data source the current env selects, e.g.
 * "live https://api.qantas.com/flight/refData/airport" or "mock mocks/airports.json".
 * The /api/airports route sends it in the X-Airports-Source header for debugging.
 */
export function describeSource(env: SourceEnv = process.env): string {
  if (env.AIRPORTS_SIMULATE_FAILURE === "1") return "simulated-failure";
  if (resolveSource(env) === "mock") return "mock mocks/airports.json";
  const url = resolveUpstreamUrl(env);
  return url === QANTAS_AIRPORTS_URL ? `live ${url}` : `upstream ${url}`;
}

async function loadLive(url: string): Promise<RawAirport[]> {
  let response: Response;
  try {
    response = await fetch(url, {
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

/**
 * Applies the test switches every source honours: AIRPORTS_MOCK_DELAY_MS waits
 * first, then AIRPORTS_SIMULATE_FAILURE=1 throws a 503 UpstreamError.
 */
export async function simulateUpstream(env: SourceEnv = process.env): Promise<void> {
  const mockDelay = Number(env.AIRPORTS_MOCK_DELAY_MS ?? 0);
  if (mockDelay > 0) await delay(mockDelay);
  if (env.AIRPORTS_SIMULATE_FAILURE === "1") {
    throw new UpstreamError("Simulated failure (AIRPORTS_SIMULATE_FAILURE=1)", 503);
  }
}

/** Returns a memoised value for `source`, or loads, stores and returns a fresh one. */
async function memoised(source: AirportSource, load: () => Promise<Airport[]>) {
  const hit = memo.get(source);
  if (hit && hit.expiresAt > Date.now()) return hit.airports;
  const airports = await load();
  memo.set(source, { airports, expiresAt: Date.now() + CACHE_TTL_MS });
  return airports;
}

/**
 * All airports, normalised and in listing order (name, then code). The same
 * array instance is returned while memoised, which lets callers cache work
 * derived from it (the v2 search index).
 */
export async function getAirports(env: SourceEnv = process.env): Promise<Airport[]> {
  await simulateUpstream(env);
  const source = resolveSource(env);
  if (source === "mock") return memoised("mock", async () => normalizeAirports(await loadMock()));

  const url = resolveUpstreamUrl(env);
  // Only memoise the real API; a custom upstream (the mock server) is hit every time.
  if (url !== QANTAS_AIRPORTS_URL) return normalizeAirports(await loadLive(url));
  return memoised("live", async () => normalizeAirports(await loadLive(url)));
}

/** Test helper: forget the in-memory caches. */
export function resetAirportsMemo(): void {
  memo.clear();
}
