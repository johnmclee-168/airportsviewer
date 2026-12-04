/**
 * @jest-environment node
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadDatasets, prepareDataset } from "../datasets.mjs";
import { rawAirports } from "@/test/fixtures";

describe("prepareDataset", () => {
  it("keeps the raw text and counts the airports", () => {
    const body = JSON.stringify(rawAirports);
    expect(prepareDataset("airports.json", body)).toMatchObject({
      file: "airports.json",
      body,
      count: 3,
    });
  });

  it("rejects a file that is not a JSON array", () => {
    expect(() => prepareDataset("bad.json", "{}")).toThrow(
      "mocks/bad.json must contain a JSON array",
    );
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
