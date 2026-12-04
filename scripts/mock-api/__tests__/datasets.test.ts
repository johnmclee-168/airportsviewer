/**
 * @jest-environment node
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadDatasets, prepareDataset, searchFieldsOf, toSummary } from "../datasets.mjs";
import { rawAirports, rawLondon, rawUnknownLocation } from "@/test/fixtures";

describe("prepareDataset", () => {
  it("keeps the raw text and counts the airports", () => {
    const body = JSON.stringify(rawAirports);
    expect(prepareDataset("airports.json", body)).toMatchObject({
      file: "airports.json",
      body,
      count: 3,
    });
  });

  it("orders records by name for v2 and indexes them for search", () => {
    const dataset = prepareDataset("airports.json", JSON.stringify(rawAirports));
    expect(dataset.records.map((a: { airportCode: string }) => a.airportCode)).toEqual([
      "AAB",
      "LHR",
      "SYD",
    ]);
    expect(dataset.summaries[1]).toEqual(toSummary(rawLondon));
    expect(dataset.index.find("syd")).toBe(dataset.records[2]);
  });

  it("rejects a file that is not a JSON array", () => {
    expect(() => prepareDataset("bad.json", "{}")).toThrow(
      "mocks/bad.json must contain a JSON array",
    );
  });
});

describe("searchFieldsOf", () => {
  it("maps a raw record onto the search fields", () => {
    expect(searchFieldsOf(rawLondon)).toEqual({
      code: "LHR",
      name: "London (Heathrow)",
      city: "London",
      countryCode: "GB",
      countryName: "United Kingdom",
      regionCode: "EU",
      international: true,
      domestic: false,
      regional: false,
    });
  });

  it("tolerates missing nested objects", () => {
    expect(searchFieldsOf({ airportCode: "XXX", airportName: "Bare" })).toMatchObject({
      city: "Bare",
      countryCode: "",
      countryName: "",
      regionCode: "",
      international: false,
    });
  });
});

describe("toSummary", () => {
  it("keeps only what a list row needs, in the full record's shape", () => {
    expect(toSummary(rawUnknownLocation)).toEqual({
      airportCode: "ZZZ",
      airportName: "Mystery Field",
      city: { cityCode: "ZZZ", cityName: undefined },
      country: { countryCode: "XX", countryName: "Nowhere" },
    });
    expect(toSummary({ airportCode: "XXX", airportName: "Bare" })).toEqual({
      airportCode: "XXX",
      airportName: "Bare",
      city: { cityCode: undefined, cityName: undefined },
      country: { countryCode: undefined, countryName: undefined },
    });
  });
});

describe("loadDatasets", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "mock-api-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("loads the datasets that exist and warns about missing ones", async () => {
    await writeFile(path.join(dir, "a.json"), JSON.stringify(rawAirports));
    const warn = jest.fn();
    const datasets = await loadDatasets(dir, { files: { full: "a.json", alt: "b.json" }, warn });
    expect(Object.keys(datasets)).toEqual(["full"]);
    expect(datasets.full.count).toBe(3);
    expect(warn).toHaveBeenCalledWith('Dataset "alt" unavailable: mocks/b.json not found');
  });

  it("fails on a corrupt dataset instead of serving it", async () => {
    await writeFile(path.join(dir, "a.json"), "not json");
    await expect(loadDatasets(dir, { files: { full: "a.json" }, warn: jest.fn() })).rejects.toThrow(
      SyntaxError,
    );
  });

  it("loads the committed snapshots by default", async () => {
    const datasets = await loadDatasets(path.join(process.cwd(), "mocks"), { warn: jest.fn() });
    expect(datasets.full.count).toBeGreaterThan(7000);
  });
});
