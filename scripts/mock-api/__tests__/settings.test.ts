/**
 * @jest-environment node
 */
import {
  DATASET_NAMES,
  isDataset,
  parseDatasetName,
  parseDelay,
  readStartupSettings,
  resolveOptions,
} from "../settings.mjs";

describe("parseDelay", () => {
  it("returns undefined when absent", () => {
    expect(parseDelay(undefined)).toBeUndefined();
    expect(parseDelay("")).toBeUndefined();
  });

  it("parses non-negative integers", () => {
    expect(parseDelay("0")).toBe(0);
    expect(parseDelay("5000")).toBe(5000);
  });

  it("returns null for anything else", () => {
    expect(parseDelay("-1")).toBeNull();
    expect(parseDelay("1.5")).toBeNull();
    expect(parseDelay("soon")).toBeNull();
  });
});

describe("datasets", () => {
  it("knows the full and alt datasets", () => {
    expect(DATASET_NAMES).toEqual(["full", "alt"]);
    expect(isDataset("alt")).toBe(true);
    expect(isDataset("toString")).toBe(false);
    expect(isDataset(undefined)).toBe(false);
  });

  it("parses dataset names", () => {
    expect(parseDatasetName(undefined)).toBeUndefined();
    expect(parseDatasetName("")).toBeUndefined();
    expect(parseDatasetName("full")).toBe("full");
    expect(parseDatasetName("huge")).toBeNull();
  });
});

describe("readStartupSettings", () => {
  it("uses defaults when nothing is set", () => {
    expect(readStartupSettings({})).toEqual({ port: 4000, delayMs: 0, dataset: "full" });
  });

  it("reads every variable", () => {
    expect(
      readStartupSettings({
        MOCK_API_PORT: "5000",
        MOCK_API_DELAY_MS: "250",
        MOCK_API_DATASET: "alt",
      }),
    ).toEqual({ port: 5000, delayMs: 250, dataset: "alt" });
  });

  it("throws a message naming the invalid variable", () => {
    expect(() => readStartupSettings({ MOCK_API_DELAY_MS: "slow" })).toThrow(
      'MOCK_API_DELAY_MS has an invalid value: "slow"',
    );
    expect(() => readStartupSettings({ MOCK_API_DATASET: "huge" })).toThrow(/MOCK_API_DATASET/);
  });
});

describe("resolveOptions", () => {
  const fallback = { delayMs: 100, dataset: "full" };
  const loaded = { full: {}, alt: {} };

  it("falls back to the current settings", () => {
    expect(resolveOptions({}, fallback, loaded)).toEqual({ delayMs: 100, dataset: "full" });
  });

  it("applies per-request overrides", () => {
    expect(resolveOptions({ delay: "0", dataset: "alt" }, fallback, loaded)).toEqual({
      delayMs: 0,
      dataset: "alt",
    });
  });

  it("rejects a bad delay or an unknown dataset", () => {
    expect(resolveOptions({ delay: "x" }, fallback, loaded)).toEqual({
      error: "delay must be a non-negative integer (milliseconds)",
    });
    expect(resolveOptions({ dataset: "huge" }, fallback, loaded)).toEqual({
      error: "dataset must be one of: full, alt",
    });
  });

  it("explains how to build a dataset that is not loaded", () => {
    expect(resolveOptions({ dataset: "alt" }, fallback, { full: {} })).toEqual({
      error: 'dataset "alt" is not built. Run: npm run mock:build-alt',
    });
  });
});
