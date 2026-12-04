/**
 * GET /api/v2/airports?page=1&pageSize=50
 *
 * One page of the airport list, in name order, for infinite scrolling:
 * `{ airports: AirportSummary[], pagination }`. Each summary has only what a
 * list row shows (code, name, city, country), so the first page is ~8 KB
 * instead of the ~2.6 MB v1 payload. 400 for bad paging, 502 when the upstream
 * fails. The data comes from a v2 upstream or is emulated over v1 (see
 * src/lib/airports/v2/source.ts).
 */
import { connection } from "next/server";
import { parsePageRequest } from "@/lib/airports/v2/query";
import { badRequest, handleV2Request } from "@/lib/airports/v2/respond";

export async function GET(request: Request) {
  // Always resolve at request time; never prerender upstream data at build.
  await connection();
  return handleV2Request(request, async (source, read) => {
    // ?page= (default 1) and ?pageSize= (default 50, max 200); anything else is a 400.
    const page = parsePageRequest(read);
    if (!page.ok) return badRequest(page.error);
    // { airports: AirportSummary[], pagination }; the client keeps asking for
    // page + 1 while pagination.hasNextPage is true.
    return { body: await source.list(page.value) };
  });
}
