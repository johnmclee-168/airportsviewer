/**
 * @jest-environment node
 */
import { createMockApiApp } from "../app.mjs";
import { prepareDataset } from "../datasets.mjs";
import { rawAirports, rawLondon, rawSydney, rawUnknownLocation } from "@/test/fixtures";
import { listen, type RunningServer } from "@/test/listen";

// Arrabury, London (Heathrow), Mystery Field, Sydney (Kingsford Smith) once sorted by name.
const datasets = {
  full: prepareDataset("airports.json", JSON.stringify([...rawAirports, rawUnknownLocation])),
  alt: prepareDataset("airports-alt.json", JSON.stringify([rawSydney])),
};

let server: RunningServer;

beforeAll(async () => {
  server = await listen(
    createMockApiApp({ datasets, settings: { delayMs: 0, dataset: "full" }, log: () => {} }),
  );
});
afterAll(() => server.close());

async function get(path: string) {
  const response = await fetch(`${server.url}/v2/flight/refData/airport${path}`);
  return { status: response.status, headers: response.headers, body: await response.json() };
}

describe("GET /v2/flight/refData/airport/list (simple list)", () => {
  it("returns the first page of summaries in name order", async () => {
    const { status, headers, body } = await get("/list?pageSize=2");
    expect(status).toBe(200);
    expect(headers.get("x-mock-dataset")).toBe("full");
    expect(body).toEqual({
      data: [
        {
          airportCode: "AAB",
          airportName: "Arrabury",
          city: { cityCode: "AAB", cityName: "Arrabury" },
          country: { countryCode: "AU", countryName: "Australia" },
        },
        {
          airportCode: "LHR",
          airportName: "London (Heathrow)",
          city: { cityCode: "LON", cityName: "London" },
          country: { countryCode: "GB", countryName: "United Kingdom" },
        },
      ],
      pagination: {
        page: 1,
        pageSize: 2,
        totalItems: 4,
        totalPages: 2,
        hasNextPage: true,
        hasPreviousPage: false,
      },
    });
  });

  it("returns later pages, and an empty page past the end", async () => {
    const second = await get("/list?page=2&pageSize=2");
    expect(second.body.data.map((a: { airportCode: string }) => a.airportCode)).toEqual([
      "ZZZ",
      "SYD",
    ]);
    expect(second.body.pagination).toMatchObject({ hasNextPage: false, hasPreviousPage: true });
    expect((await get("/list?page=3&pageSize=2")).body.data).toEqual([]);
  });

  it("keeps a missing city name missing (clients decide the fallback)", async () => {
    const { body } = await get("/list?page=3&pageSize=1");
    expect(body.data[0]).toMatchObject({ airportCode: "ZZZ", city: { cityCode: "ZZZ" } });
    expect(body.data[0].city.cityName).toBeUndefined();
  });

  it("rejects bad paging parameters with 400", async () => {
    expect(await get("/list?pageSize=500")).toMatchObject({
      status: 400,
      body: { error: "pageSize must be an integer from 1 to 200" },
    });
    expect((await get("/list?page=1&page=2")).status).toBe(400);
  });

  it("rejects an unknown dataset with 400", async () => {
    expect(await get("/list?dataset=huge")).toMatchObject({
      status: 400,
      body: { error: "dataset must be one of: full, alt" },
    });
  });

  it("honours the dataset override", async () => {
    const { headers, body } = await get("/list?dataset=alt");
    expect(headers.get("x-mock-dataset")).toBe("alt");
    expect(body.pagination.totalItems).toBe(1);
  });
});

describe("GET /v2/flight/refData/airport (full list)", () => {
  it("pages through complete records in name order", async () => {
    const { body } = await get("?page=4&pageSize=1");
    expect(body.data).toEqual([rawSydney]);
    expect(body.pagination).toMatchObject({ page: 4, totalItems: 4, totalPages: 4 });
  });

  it("uses a default page size of 50", async () => {
    const { body } = await get("");
    expect(body.data).toHaveLength(4);
    expect(body.pagination.pageSize).toBe(50);
  });
});

describe("GET /v2/flight/refData/airport/search", () => {
  it("ranks an exact code match first and returns summaries", async () => {
    const { body } = await get("/search?q=lhr");
    expect(body.data).toEqual([
      {
        airportCode: "LHR",
        airportName: "London (Heathrow)",
        city: { cityCode: "LON", cityName: "London" },
        country: { countryCode: "GB", countryName: "United Kingdom" },
      },
    ]);
    expect(body.pagination.totalItems).toBe(1);
  });

  it("filters by country, region and type, and pages the results", async () => {
    const codes = async (query: string) =>
      (await get(`/search?${query}`)).body.data.map((a: { airportCode: string }) => a.airportCode);
    expect(await codes("country=au")).toEqual(["AAB", "SYD"]);
    expect(await codes("region=EU")).toEqual(["LHR"]);
    expect(await codes("type=international")).toEqual(["LHR", "SYD"]);
    expect(await codes("q=australia&type=international")).toEqual(["SYD"]);
    expect(await codes("country=AU&pageSize=1&page=2")).toEqual(["SYD"]);
  });

  it("returns an empty first page when nothing matches", async () => {
    const { status, body } = await get("/search?q=atlantis");
    expect(status).toBe(200);
    expect(body).toEqual({
      data: [],
      pagination: {
        page: 1,
        pageSize: 50,
        totalItems: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    });
  });

  it("rejects bad filters with 400", async () => {
    expect(await get("/search?type=cargo")).toMatchObject({
      status: 400,
      body: { error: "type must be one of: international, domestic, regional" },
    });
  });
});

describe("GET /v2/flight/refData/airport/:code", () => {
  it("returns the full record, case-insensitively", async () => {
    expect(await get("/lhr")).toMatchObject({ status: 200, body: rawLondon });
  });

  it("answers 404 for an unknown code", async () => {
    expect(await get("/XYZ")).toEqual({
      status: 404,
      headers: expect.anything(),
      body: { error: 'No airport with code "XYZ"' },
    });
  });

  it("does not treat the list and search paths as codes", async () => {
    expect((await get("/list")).body.pagination).toBeDefined();
    expect((await get("/search")).body.pagination).toBeDefined();
  });
});
