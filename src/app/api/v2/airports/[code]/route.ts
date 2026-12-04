/**
 * GET /api/v2/airports/[code]
 *
 * One airport's full details, `{ airport: Airport }`, for the detail screen. The
 * code is case-insensitive. 400 when it is not a 3-character code, 404 when no
 * airport has it, 502 when the upstream fails. Static segments win over this
 * dynamic one, so /api/v2/airports/search is never read as a code.
 */
import { connection } from "next/server";
import { badRequest, handleV2Request } from "@/lib/airports/v2/respond";

const AIRPORT_CODE = /^[A-Za-z0-9]{3}$/;

export async function GET(request: Request, ctx: RouteContext<"/api/v2/airports/[code]">) {
  await connection();
  const code = (await ctx.params).code.trim().toUpperCase();
  return handleV2Request(request, async (source) => {
    if (!AIRPORT_CODE.test(code)) return badRequest("code must be a 3-character airport code");
    const airport = await source.detail(code);
    return airport
      ? { body: { airport } }
      : { status: 404, body: { error: `No airport with code "${code}"` } };
  });
}
