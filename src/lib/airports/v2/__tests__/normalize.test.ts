import { isPaged, isPagination, normalizeSummary, summarize } from "../normalize";
import { london } from "@/test/fixtures";

const pagination = {
  page: 1,
  pageSize: 50,
  totalItems: 1,
  totalPages: 1,
  hasNextPage: false,
  hasPreviousPage: false,
};

describe("normalizeSummary", () => {
  it("maps an upstream list item to a summary", () => {
    expect(
      normalizeSummary({
        airportCode: "LHR",
        airportName: "London (Heathrow)",
        city: { cityCode: "LON", cityName: "London" },
        country: { countryCode: "GB", countryName: "United Kingdom" },
      }),
    ).toEqual({
      code: "LHR",
      name: "London (Heathrow)",
      city: { code: "LON", name: "London" },
      country: { code: "GB", name: "United Kingdom" },
    });
  });

  it("falls back to the airport for a missing city, and blanks for a missing country", () => {
    expect(normalizeSummary({ airportCode: "ZZZ", airportName: "Mystery Field" })).toEqual({
      code: "ZZZ",
      name: "Mystery Field",
      city: { code: "ZZZ", name: "Mystery Field" },
      country: { code: "", name: "" },
    });
  });
});

describe("summarize", () => {
  it("keeps only the list fields of a full airport", () => {
    expect(summarize(london)).toEqual({
      code: "LHR",
      name: "London (Heathrow)",
      city: { code: "LON", name: "London" },
      country: { code: "GB", name: "United Kingdom" },
    });
  });
});

describe("isPagination", () => {
  it("accepts complete metadata", () => {
    expect(isPagination(pagination)).toBe(true);
  });

  it.each([
    null,
    "page 1",
    { ...pagination, page: "1" },
    { ...pagination, totalPages: 1.5 },
    { ...pagination, hasNextPage: "no" },
    { ...pagination, hasPreviousPage: undefined },
  ])("rejects %p", (value) => {
    expect(isPagination(value)).toBe(false);
  });
});

describe("isPaged", () => {
  it("accepts an envelope whose items have codes", () => {
    expect(isPaged({ data: [{ airportCode: "LHR" }], pagination })).toBe(true);
    expect(isPaged({ data: [], pagination })).toBe(true);
  });

  it.each([
    null,
    { data: "nope", pagination },
    { data: [{ code: "LHR" }], pagination },
    { data: [null], pagination },
    { data: [] },
  ])("rejects %p", (value) => {
    expect(isPaged(value)).toBe(false);
  });
});
