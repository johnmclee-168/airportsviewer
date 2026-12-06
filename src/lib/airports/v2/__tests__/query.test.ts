import {
  byNameThenCode,
  createSearchIndex,
  DEFAULT_PAGE_SIZE,
  foldText,
  isAirportType,
  MAX_PAGE_SIZE,
  MAX_QUERY_LENGTH,
  paginate,
  parsePageRequest,
  parseSearchFilters,
  toQueryString,
  type SearchFields,
  type SearchFilters,
} from "../query";

/** Builds a ParamReader from a plain object, like URLSearchParams.get would. */
const params =
  (values: Record<string, string>) =>
  (name: string): string | undefined =>
    values[name];

function fields(
  overrides: Partial<SearchFields> & Pick<SearchFields, "code" | "name">,
): SearchFields {
  return {
    city: overrides.name,
    countryCode: "AU",
    countryName: "Australia",
    regionCode: "AU",
    international: false,
    domestic: false,
    regional: false,
    ...overrides,
  };
}

const NONE: SearchFilters = { q: "", country: null, region: null, type: null };

const dataset: SearchFields[] = [
  fields({ code: "AAB", name: "Arrabury", city: "Arrabury" }),
  fields({
    code: "LHR",
    name: "London (Heathrow)",
    city: "London",
    countryCode: "GB",
    countryName: "United Kingdom",
    regionCode: "EU",
    international: true,
  }),
  fields({ code: "SYD", name: "Sydney (Kingsford Smith)", city: "Sydney", international: true }),
  fields({ code: "SWZ", name: "Sydney West", city: "Sydney", domestic: true }),
  fields({
    code: "ZRH",
    name: "Zürich",
    city: "Zürich",
    countryCode: "CH",
    countryName: "Switzerland",
    regionCode: "EU",
    regional: true,
  }),
];

describe("parsePageRequest", () => {
  it("defaults to the first page of 50", () => {
    expect(parsePageRequest(params({}))).toEqual({
      ok: true,
      value: { page: 1, pageSize: DEFAULT_PAGE_SIZE },
    });
    expect(parsePageRequest(params({ page: " ", pageSize: "" }))).toMatchObject({
      value: { page: 1, pageSize: 50 },
    });
  });

  it("accepts explicit values, trimming whitespace", () => {
    expect(parsePageRequest(params({ page: " 3 ", pageSize: "200" }))).toEqual({
      ok: true,
      value: { page: 3, pageSize: MAX_PAGE_SIZE },
    });
  });

  it.each([["0"], ["-1"], ["1.5"], ["abc"], ["2e3"]])("rejects page=%s", (page) => {
    expect(parsePageRequest(params({ page }))).toEqual({
      ok: false,
      error: "page must be a positive integer",
    });
  });

  it.each([["0"], ["201"], ["ten"]])("rejects pageSize=%s", (pageSize) => {
    expect(parsePageRequest(params({ pageSize }))).toEqual({
      ok: false,
      error: "pageSize must be an integer from 1 to 200",
    });
  });
});

describe("parseSearchFilters", () => {
  it("returns empty filters when nothing is given", () => {
    expect(parseSearchFilters(params({}))).toEqual({ ok: true, value: NONE });
  });

  it("normalises text, codes and type", () => {
    expect(
      parseSearchFilters(params({ q: "  syd ", country: "au", region: " eu ", type: "Domestic" })),
    ).toEqual({ ok: true, value: { q: "syd", country: "AU", region: "EU", type: "domestic" } });
  });

  it("rejects a query that is too long", () => {
    expect(parseSearchFilters(params({ q: "x".repeat(MAX_QUERY_LENGTH + 1) }))).toEqual({
      ok: false,
      error: "q must be at most 100 characters",
    });
  });

  it("rejects malformed country and region codes", () => {
    expect(parseSearchFilters(params({ country: "AUS" }))).toMatchObject({
      ok: false,
      error: "country must be a 2-letter ISO code",
    });
    expect(parseSearchFilters(params({ region: "1" }))).toMatchObject({
      ok: false,
      error: "region must be a 2-letter region code",
    });
  });

  it("rejects an unknown airport type", () => {
    expect(parseSearchFilters(params({ type: "military" }))).toEqual({
      ok: false,
      error: "type must be one of: international, domestic, regional",
    });
  });
});

describe("isAirportType", () => {
  it("recognises the three airport types only", () => {
    expect(["international", "domestic", "regional"].every(isAirportType)).toBe(true);
    expect(isAirportType("cargo")).toBe(false);
  });
});

describe("paginate", () => {
  const items = Array.from({ length: 7 }, (_, i) => i + 1);

  it("returns the first page with metadata", () => {
    expect(paginate(items, { page: 1, pageSize: 3 })).toEqual({
      data: [1, 2, 3],
      pagination: {
        page: 1,
        pageSize: 3,
        totalItems: 7,
        totalPages: 3,
        hasNextPage: true,
        hasPreviousPage: false,
      },
    });
  });

  it("returns a short last page", () => {
    const { data, pagination } = paginate(items, { page: 3, pageSize: 3 });
    expect(data).toEqual([7]);
    expect(pagination).toMatchObject({ hasNextPage: false, hasPreviousPage: true });
  });

  it("returns an empty page past the end rather than failing", () => {
    expect(paginate(items, { page: 9, pageSize: 3 }).data).toEqual([]);
  });

  it("handles an empty list", () => {
    expect(paginate([], { page: 1, pageSize: 50 }).pagination).toEqual({
      page: 1,
      pageSize: 50,
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    });
  });
});

describe("foldText", () => {
  it("lower-cases, trims and removes accents", () => {
    expect(foldText("  ZÜRICH Ålesund ")).toBe("zurich alesund");
  });
});

describe("byNameThenCode", () => {
  it("orders by name, then by code for equal names", () => {
    const sorted = [
      { name: "Sydney", code: "SYD" },
      { name: "Adelaide", code: "ADL" },
      { name: "Sydney", code: "SWZ" },
    ].sort(byNameThenCode);
    expect(sorted.map((a) => a.code)).toEqual(["ADL", "SWZ", "SYD"]);
  });
});

describe("createSearchIndex", () => {
  const index = createSearchIndex(dataset, (item) => item);
  const codes = (filters: Partial<SearchFilters>) =>
    index.search({ ...NONE, ...filters }).map((item) => item.code);

  it("returns everything, in input order, without filters", () => {
    expect(index.size).toBe(5);
    expect(codes({})).toEqual(["AAB", "LHR", "SYD", "SWZ", "ZRH"]);
  });

  it("ranks an exact code match first", () => {
    expect(codes({ q: "swz" })).toEqual(["SWZ"]);
    expect(codes({ q: "SYD" })).toEqual(["SYD", "SWZ"]);
  });

  it("ranks name or city prefixes above other matches", () => {
    // "lon" starts London's name; it does not match anything else.
    expect(codes({ q: "lon" })).toEqual(["LHR"]);
    // "sydney" prefixes both Sydney airports; "australia" only matches by country.
    expect(codes({ q: "sydney" })).toEqual(["SYD", "SWZ"]);
  });

  it("matches every word anywhere in code, name, city and country", () => {
    expect(codes({ q: "heathrow kingdom" })).toEqual(["LHR"]);
    expect(codes({ q: "australia" })).toEqual(["AAB", "SYD", "SWZ"]);
    expect(codes({ q: "atlantis" })).toEqual([]);
  });

  it("ignores case and accents", () => {
    expect(codes({ q: "ZURICH" })).toEqual(["ZRH"]);
  });

  it("filters by country, region and type, alone or combined with text", () => {
    expect(codes({ country: "GB" })).toEqual(["LHR"]);
    expect(codes({ region: "EU" })).toEqual(["LHR", "ZRH"]);
    expect(codes({ type: "international" })).toEqual(["LHR", "SYD"]);
    expect(codes({ type: "regional" })).toEqual(["ZRH"]);
    expect(codes({ q: "sydney", type: "domestic" })).toEqual(["SWZ"]);
    expect(codes({ country: "AU", region: "EU" })).toEqual([]);
  });

  it("finds an airport by code, case-insensitively", () => {
    expect(index.find(" lhr ")?.name).toBe("London (Heathrow)");
    expect(index.find("XXX")).toBeUndefined();
  });
});

describe("toQueryString", () => {
  it("drops empty values and encodes the rest", () => {
    expect(
      toQueryString({ q: "new york", type: null, region: undefined, page: 2, country: "" }),
    ).toBe("?q=new+york&page=2");
  });

  it("returns an empty string when there is nothing to send", () => {
    expect(toQueryString({ q: "" })).toBe("");
  });
});
