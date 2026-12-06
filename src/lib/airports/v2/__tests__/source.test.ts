/**
 * @jest-environment node
 */
import { createMockApiApp } from "../../../../../scripts/mock-api/app.mjs";
import { prepareDataset } from "../../../../../scripts/mock-api/datasets.mjs";
import { normalizeAirports } from "../../normalize";
import { getAirports, resetAirportsMemo, type SourceEnv } from "../../source";
import type { RawAirport } from "../../types";
import { createSearchIndex, type PageRequest, type SearchFilters } from "../query";
import { createV2Source, describeV2Source, resolveV2UpstreamUrl } from "../source";
import { rawAirports, rawUnknownLocation, sydney } from "@/test/fixtures";
import { listen, type RunningServer } from "@/test/listen";

jest.mock("../query", () => {
  const actual = jest.requireActual("../query");
  return { ...actual, createSearchIndex: jest.fn(actual.createSearchIndex) };
});
jest.mock("../../source", () => {
  const actual = jest.requireActual("../../source");
  return { ...actual, getAirports: jest.fn(actual.getAirports) };
});

/** Fixtures plus generated airports, so there is more than one page to walk. */
const rawDataset: RawAirport[] = [
  ...rawAirports,
  rawUnknownLocation,
  ...Array.from({ length: 6 }, (_, i) => ({
    ...rawAirports[0],
    airportCode: `G0${i}`,
    airportName: `Generated ${i}`,
    domesticAirport: i % 2 === 0,
  })),
];
const normalized = normalizeAirports(rawDataset);
const mockedGetAirports = jest.mocked(getAirports);

let upstream: RunningServer;
let upstreamEnv: SourceEnv;

beforeAll(async () => {
  const datasets = { full: prepareDataset("airports.json", JSON.stringify(rawDataset)) };
  upstream = await listen(
    createMockApiApp({ datasets, settings: { delayMs: 0, dataset: "full" }, log: () => {} }),
  );
  upstreamEnv = { AIRPORTS_V2_UPSTREAM_URL: `${upstream.url}/v2/flight/refData/airport/` };
});
afterAll(() => upstream.close());
afterEach(() => {
  mockedGetAirports.mockClear();
  resetAirportsMemo();
  jest.restoreAllMocks();
});

const none: SearchFilters = { q: "", country: null, region: null, type: null };
const firstPage: PageRequest = { page: 1, pageSize: 4 };

describe("resolveV2UpstreamUrl / describeV2Source", () => {
  it("is off unless AIRPORTS_V2_UPSTREAM_URL is set, and drops trailing slashes", () => {
    expect(resolveV2UpstreamUrl({})).toBeNull();
    expect(resolveV2UpstreamUrl({ AIRPORTS_V2_UPSTREAM_URL: "  " })).toBeNull();
    expect(resolveV2UpstreamUrl({ AIRPORTS_V2_UPSTREAM_URL: "http://x/v2//" })).toBe("http://x/v2");
  });

  it("names the mode in the source description", () => {
    expect(describeV2Source({ AIRPORTS_V2_UPSTREAM_URL: "http://x/v2" })).toBe(
      "upstream-v2 http://x/v2",
    );
    expect(describeV2Source({ AIRPORTS_SOURCE: "mock" })).toBe(
      "v2 emulated over mock mocks/airports.json",
    );
    expect(describeV2Source({ AIRPORTS_SIMULATE_FAILURE: "1" })).toBe("simulated-failure");
    expect(createV2Source({ AIRPORTS_SOURCE: "mock" }).description).toMatch(/^v2 emulated/);
  });
});

describe("emulated v2 (over the v1 data)", () => {
  beforeEach(() => mockedGetAirports.mockResolvedValue(normalized));
  const source = () => createV2Source({});

  it("pages the list as summaries", async () => {
    const page = await source().list({ page: 2, pageSize: 4 });
    expect(page.pagination).toEqual({
      page: 2,
      pageSize: 4,
      totalItems: 10,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });
    expect(page.airports).toHaveLength(4);
    expect(Object.keys(page.airports[0])).toEqual(["code", "name", "city", "country"]);
  });

  it("searches with filters", async () => {
    const page = await source().search({ ...none, q: "generated", type: "domestic" }, firstPage);
    expect(page.airports.map((a) => a.code)).toEqual(["G00", "G02", "G04"]);
  });

  it("finds one airport, or null", async () => {
    expect(await source().detail("SYD")).toEqual(sydney);
    expect(await source().detail("XYZ")).toBeNull();
  });

  it("builds the search index once per memoised list", async () => {
    const memoised = [...normalized];
    mockedGetAirports.mockResolvedValue(memoised);
    jest.mocked(createSearchIndex).mockClear();
    await source().detail("SYD");
    await source().search({ ...none, q: "lon" }, firstPage);
    expect(createSearchIndex).toHaveBeenCalledTimes(1);
    expect(createSearchIndex).toHaveBeenCalledWith(memoised, expect.any(Function));
  });

  it("works over the real snapshot", async () => {
    mockedGetAirports.mockImplementation(jest.requireActual("../../source").getAirports);
    const snapshot = createV2Source({ AIRPORTS_SOURCE: "mock" });
    const page = await snapshot.list({ page: 1, pageSize: 50 });
    expect(page.pagination.totalItems).toBeGreaterThan(7000);
    expect((await snapshot.search({ ...none, q: "syd" }, firstPage)).airports[0].code).toBe("SYD");
  });
});

describe("upstream v2 (the Express mock)", () => {
  const source = () => createV2Source(upstreamEnv);

  it("proxies the list, search and detail endpoints", async () => {
    const list = await source().list(firstPage);
    expect(list.pagination.totalItems).toBe(10);
    expect(list.airports[0]).toEqual({
      code: "AAB",
      name: "Arrabury",
      city: { code: "AAB", name: "Arrabury" },
      country: { code: "AU", name: "Australia" },
    });
    const search = await source().search({ ...none, q: "lhr" }, firstPage);
    expect(search.airports.map((a) => a.code)).toEqual(["LHR"]);
    expect(await source().detail("syd")).toEqual(sydney);
    expect(await source().detail("XYZ")).toBeNull();
  });

  it.each<[string, SearchFilters | null, PageRequest]>([
    ["first list page", null, firstPage],
    ["last list page", null, { page: 3, pageSize: 4 }],
    ["list past the end", null, { page: 9, pageSize: 4 }],
    ["text search", { ...none, q: "a" }, firstPage],
    ["filtered search, page 2", { ...none, type: "domestic" }, { page: 2, pageSize: 2 }],
    ["country + region", { ...none, country: "AU", region: "AU" }, firstPage],
  ])("returns exactly what emulation returns: %s", async (_label, filters, page) => {
    mockedGetAirports.mockResolvedValue(normalized);
    const emulated = createV2Source({});
    const proxied = source();
    const run = (s: typeof emulated) => (filters ? s.search(filters, page) : s.list(page));
    expect(await run(proxied)).toEqual(await run(emulated));
  });

  it("applies the simulated failure switch", async () => {
    await expect(
      createV2Source({ ...upstreamEnv, AIRPORTS_SIMULATE_FAILURE: "1" }).list(firstPage),
    ).rejects.toMatchObject({ name: "UpstreamError", status: 503 });
  });
});

describe("upstream v2 failures", () => {
  let broken: RunningServer;
  let reply: (res: import("node:http").ServerResponse) => void;

  beforeAll(async () => {
    broken = await listen((_req, res) => reply(res));
  });
  afterAll(() => broken.close());

  const source = () => createV2Source({ AIRPORTS_V2_UPSTREAM_URL: broken.url });
  const json = (status: number, body: string) => (res: import("node:http").ServerResponse) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body);
  };

  it("reports an error status", async () => {
    reply = json(500, "{}");
    await expect(source().list(firstPage)).rejects.toMatchObject({
      message: "Airports service responded with 500",
      status: 500,
    });
  });

  it("reports invalid JSON", async () => {
    reply = json(200, "<html>");
    await expect(source().list(firstPage)).rejects.toThrow("returned invalid JSON");
  });

  it("reports a payload that is not a page", async () => {
    reply = json(200, JSON.stringify({ data: [{ nope: 1 }] }));
    await expect(source().search(none, firstPage)).rejects.toThrow("unexpected payload");
  });

  it("reports a detail payload that is not an airport", async () => {
    reply = json(200, JSON.stringify({ error: "?" }));
    await expect(source().detail("SYD")).rejects.toThrow("unexpected payload");
  });

  it("reports an unreachable upstream", async () => {
    const closed = await listen(() => undefined);
    await closed.close();
    await expect(
      createV2Source({ AIRPORTS_V2_UPSTREAM_URL: closed.url }).list(firstPage),
    ).rejects.toThrow("Could not reach the airports service");
  });
});
