/**
 * Shared plumbing for the /api/v2 route handlers: builds the data source,
 * reads query parameters, and turns the handler's result into a JSON Response
 * with the right status and headers.
 *
 * - 200: cacheable for 5 minutes (stale-while-revalidate for an hour), like v1.
 * - 400/404: not cached; the handler supplies { error }.
 * - 502: the upstream failed; the message is passed on for UpstreamError and
 *   hidden behind a generic one for anything unexpected.
 * Every response carries X-Airports-Source so the browser console can say
 * where the data came from.
 */
import { SOURCE_HEADER } from "../client";
import { UpstreamError, type SourceEnv } from "../source";
import type { ParamReader } from "./query";
import { createV2Source, type V2Source } from "./source";

/**
 * Browsers and CDNs may reuse a page for 5 minutes, then serve it stale for up
 * to an hour while revalidating. Safe because each page URL is fixed (page and
 * pageSize are in the query string) and airports change rarely.
 */
export const V2_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=3600";

/** What a v2 handler returns: a JSON body and, unless 200, its status. */
export interface V2Result {
  status?: number;
  body: unknown;
}

/** Route-specific logic: validate params, ask the source, return a result. */
export type V2Handler = (source: V2Source, read: ParamReader) => Promise<V2Result>;

/** A 400 result with a message for the client. */
export function badRequest(error: string): V2Result {
  return { status: 400, body: { error } };
}

/** Adapts the request's query string to the shared parsers' ParamReader. */
export function readerFor(request: Request): ParamReader {
  const params = new URL(request.url).searchParams;
  return (name) => params.get(name) ?? undefined;
}

/**
 * Runs a v2 handler and turns its result (or failure) into a JSON Response.
 * Every route is a thin wrapper around this, so status codes, caching and the
 * source header behave the same on /api/v2/airports, /search and /[code].
 */
export async function handleV2Request(
  request: Request,
  handler: V2Handler,
  env: SourceEnv = process.env,
): Promise<Response> {
  const source = createV2Source(env);
  // Sent on success and failure alike, so the console can always say where data came from.
  const headers: Record<string, string> = { [SOURCE_HEADER]: source.description };
  try {
    const { status = 200, body } = await handler(source, readerFor(request));
    // Only successes are cacheable; a 400/404 must not stick in a browser cache.
    if (status === 200) headers["Cache-Control"] = V2_CACHE_CONTROL;
    return Response.json(body, { status, headers });
  } catch (error) {
    // Upstream problems are safe to describe; anything else could leak internals.
    const message =
      error instanceof UpstreamError ? error.message : "Unexpected error loading airports";
    console.error("[api/v2]", error);
    return Response.json({ error: message }, { status: 502, headers });
  }
}
