/**
 * GET /api/v2/airports/search?q=syd&country=AU&region=AU&type=international&page=1
 *
 * Server-side search with filters, paginated like the list:
 * `{ airports: AirportSummary[], pagination }`. `q` matches code, name, city and
 * country (case and accents ignored); an exact code match comes first, then
 * name/city prefixes, then the rest in name order. `country`/`region` are
 * 2-letter codes and `type` is international | domestic | regional. 400 for bad
 * parameters, 502 when the upstream fails.
 */
import { connection } from "next/server";
import { parsePageRequest, parseSearchFilters } from "@/lib/airports/v2/query";
import { badRequest, handleV2Request } from "@/lib/airports/v2/respond";

export async function GET(request: Request) {
  await connection();
  return handleV2Request(request, async (source, read) => {
    // Filters first, then paging: both must be valid before any data is touched.
    const filters = parseSearchFilters(read);
    if (!filters.ok) return badRequest(filters.error);
    const page = parsePageRequest(read);
    if (!page.ok) return badRequest(page.error);
    // The whole match list is ranked once, then this page is cut from it, so
    // totalItems is the number of matches and pages never overlap.
    return { body: await source.search(filters.value, page.value) };
  });
}
