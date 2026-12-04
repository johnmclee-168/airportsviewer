/**
 * @jest-environment node
 */
import { GET as getDetail } from "../[code]/route";
import { GET as getList } from "../route";
import { GET as searchAirports } from "../search/route";
import { getAirports, UpstreamError } from "@/lib/airports/source";
import { airports, sydney } from "@/test/fixtures";

jest.mock("next/server", () => ({ connection: jest.fn(async () => undefined) }));
jest.mock("@/lib/airports/source", () => {
  const actual = jest.requireActual("@/lib/airports/source");
  return { ...actual, getAirports: jest.fn() };
});

const mockedGetAirports = jest.mocked(getAirports);
const request = (path: string) => new Request(`http://localhost${path}`);
const detail = (code: string) =>
  getDetail(request(`/api/v2/airports/${code}`), { params: Promise.resolve({ code }) });

beforeEach(() => {
  mockedGetAirports.mockClear();
  mockedGetAirports.mockResolvedValue(airports);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe("GET /api/v2/airports", () => {
  it("returns one page of summaries with cache and source headers", async () => {
    const response = await getList(request("/api/v2/airports?page=2&pageSize=2"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=300, stale-while-revalidate=3600",
    );
    expect(response.headers.get("X-Airports-Source")).toMatch(/^(v2 emulated|upstream-v2)/);
    expect(await response.json()).toEqual({
      airports: [
        {
          code: "SYD",
          name: "Sydney (Kingsford Smith)",
          city: { code: "SYD", name: "Sydney" },
          country: { code: "AU", name: "Australia" },
        },
      ],
      pagination: {
        page: 2,
        pageSize: 2,
        totalItems: 3,
        totalPages: 2,
        hasNextPage: false,
        hasPreviousPage: true,
      },
    });
  });

  it("rejects bad paging with 400 and no caching", async () => {
    const response = await getList(request("/api/v2/airports?page=0"));
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBeNull();
    expect(await response.json()).toEqual({ error: "page must be a positive integer" });
  });

  it("returns 502 with the upstream message when the upstream fails", async () => {
    mockedGetAirports.mockRejectedValue(new UpstreamError("Airports service responded with 503"));
    const response = await getList(request("/api/v2/airports"));
    expect(response.status).toBe(502);
    expect(response.headers.get("X-Airports-Source")).toBeTruthy();
    expect(await response.json()).toEqual({ error: "Airports service responded with 503" });
  });

  it("hides unexpected errors behind a generic message", async () => {
    mockedGetAirports.mockRejectedValue(new Error("boom"));
    const response = await getList(request("/api/v2/airports"));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Unexpected error loading airports" });
  });
});

describe("GET /api/v2/airports/search", () => {
  it("returns matching summaries, best match first", async () => {
    const response = await searchAirports(request("/api/v2/airports/search?q=lhr"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.airports.map((a: { code: string }) => a.code)).toEqual(["LHR"]);
    expect(body.pagination.totalItems).toBe(1);
  });

  it("applies filters and paging together", async () => {
    const response = await searchAirports(
      request("/api/v2/airports/search?country=au&pageSize=1&page=2"),
    );
    const body = await response.json();
    expect(body.airports.map((a: { code: string }) => a.code)).toEqual(["SYD"]);
    expect(body.pagination).toMatchObject({ totalItems: 2, totalPages: 2 });
  });

  it("rejects bad filters and bad paging with 400", async () => {
    const badType = await searchAirports(request("/api/v2/airports/search?type=cargo"));
    expect(badType.status).toBe(400);
    expect(await badType.json()).toEqual({
      error: "type must be one of: international, domestic, regional",
    });
    const badPage = await searchAirports(request("/api/v2/airports/search?q=syd&pageSize=999"));
    expect(badPage.status).toBe(400);
  });
});

describe("GET /api/v2/airports/[code]", () => {
  it("returns the airport's full details, case-insensitively", async () => {
    const response = await detail("syd");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ airport: sydney });
  });

  it("returns 404 for an unknown code", async () => {
    const response = await detail("XYZ");
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBeNull();
    expect(await response.json()).toEqual({ error: 'No airport with code "XYZ"' });
  });

  it("returns 400 for something that is not an airport code", async () => {
    const response = await detail("sydney");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "code must be a 3-character airport code" });
    expect(mockedGetAirports).not.toHaveBeenCalled();
  });
});
