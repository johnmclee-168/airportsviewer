import { AirportsError } from "../../client";
import {
  BROWSE_QUERY,
  detailUrl,
  feedKey,
  fetchDetail,
  fetchPage,
  isBrowseQuery,
  pageUrl,
  type FeedQuery,
} from "../client";
import { memoryCache, type ResponseCache } from "../responseCache";
import { pageBody } from "@/test/fakeApi";
import { sydney } from "@/test/fixtures";

const syd: FeedQuery = { q: " syd ", type: null, region: null };
const intlAsia: FeedQuery = { q: "", type: "international", region: "AS" };
const page1 = pageBody(
  [{ code: "SYD", name: "Sydney", city: sydney.city, country: sydney.country }],
  1,
  50,
);

function respond(status: number, body: unknown) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: status < 400,
    status,
    statusText: "",
    headers: new Headers(),
    json: async () => body,
  });
}

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
}

let cache: ResponseCache;
beforeEach(() => {
  cache = memoryCache();
});
afterEach(() => setOnline(true));

describe("queries and URLs", () => {
  it("treats no text and no filters as browsing", () => {
    expect(isBrowseQuery(BROWSE_QUERY)).toBe(true);
    expect(isBrowseQuery({ ...BROWSE_QUERY, q: "  " })).toBe(true);
    expect(isBrowseQuery(syd)).toBe(false);
    expect(isBrowseQuery(intlAsia)).toBe(false);
  });

  it("builds list, search and detail URLs", () => {
    expect(pageUrl(BROWSE_QUERY, 3)).toBe("/api/v2/airports?page=3&pageSize=50");
    expect(pageUrl(syd, 1)).toBe("/api/v2/airports/search?q=syd&page=1&pageSize=50");
    expect(pageUrl(intlAsia, 2, 10)).toBe(
      "/api/v2/airports/search?type=international&region=AS&page=2&pageSize=10",
    );
    expect(detailUrl(" syd ")).toBe("/api/v2/airports/SYD");
    expect(detailUrl("a/b")).toBe("/api/v2/airports/A%2FB");
  });

  it("gives equivalent queries the same key", () => {
    expect(feedKey(syd)).toBe(feedKey({ ...syd, q: "syd" }));
    expect(feedKey(BROWSE_QUERY)).toBe("?");
    expect(feedKey(intlAsia)).toBe("?type=international&region=AS");
  });
});

describe("fetchPage", () => {
  it("returns a fresh page and saves list pages for offline use", async () => {
    respond(200, page1);
    const result = await fetchPage(BROWSE_QUERY, 1, { cache });
    expect(result).toEqual({
      value: page1,
      fromCache: false,
      savedAt: expect.any(Number),
      error: null,
    });
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/v2/airports?page=1&pageSize=50",
      expect.any(Object),
    );
    await expect(cache.read("/api/v2/airports?page=1&pageSize=50")).resolves.toMatchObject({
      value: page1,
    });
  });

  it("serves the saved page when offline", async () => {
    await cache.write("/api/v2/airports?page=1&pageSize=50", page1, 1000);
    setOnline(false);
    global.fetch = jest.fn();
    const result = await fetchPage(BROWSE_QUERY, 1, { cache });
    expect(result).toMatchObject({ value: page1, fromCache: true, savedAt: 1000 });
    expect(result.error?.kind).toBe("offline");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("serves the saved page when the server fails", async () => {
    await cache.write("/api/v2/airports?page=2&pageSize=50", page1, 1000);
    respond(502, { error: "Airports service responded with 503" });
    const result = await fetchPage(BROWSE_QUERY, 2, { cache });
    expect(result).toMatchObject({ fromCache: true, error: { kind: "server", status: 502 } });
  });

  it("throws when there is nothing saved to fall back to", async () => {
    respond(502, {});
    await expect(fetchPage(BROWSE_QUERY, 1, { cache })).rejects.toMatchObject({ kind: "server" });
  });

  it("never saves or falls back for searches", async () => {
    respond(200, page1);
    await fetchPage(syd, 1, { cache });
    await expect(cache.read(pageUrl(syd, 1))).resolves.toBeNull();
    await cache.write(pageUrl(syd, 1), page1);
    setOnline(false);
    await expect(fetchPage(syd, 1, { cache })).rejects.toMatchObject({ kind: "offline" });
  });

  it("does not fall back on a client error", async () => {
    await cache.write("/api/v2/airports?page=1&pageSize=50", page1);
    respond(400, { error: "page must be a positive integer" });
    await expect(fetchPage(BROWSE_QUERY, 1, { cache })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects a body that is not a page", async () => {
    respond(200, { airports: [] });
    await expect(fetchPage(BROWSE_QUERY, 1, { cache })).rejects.toMatchObject({ kind: "invalid" });
  });

  it("passes caller aborts through untouched", async () => {
    const controller = new AbortController();
    controller.abort();
    const abort = new DOMException("aborted", "AbortError");
    global.fetch = jest.fn().mockRejectedValue(abort);
    await cache.write("/api/v2/airports?page=1&pageSize=50", page1);
    await expect(fetchPage(BROWSE_QUERY, 1, { cache, signal: controller.signal })).rejects.toBe(
      abort,
    );
  });
});

describe("fetchDetail", () => {
  it("returns the airport and saves it", async () => {
    respond(200, { airport: sydney });
    expect(await fetchDetail("syd", { cache })).toMatchObject({ value: sydney, fromCache: false });
    await expect(cache.read("/api/v2/airports/SYD")).resolves.toMatchObject({
      value: { airport: sydney },
    });
  });

  it("returns null for an unknown airport", async () => {
    respond(404, { error: 'No airport with code "XYZ"' });
    expect(await fetchDetail("XYZ", { cache })).toMatchObject({ value: null, error: null });
  });

  it("serves a saved airport when offline", async () => {
    await cache.write("/api/v2/airports/SYD", { airport: sydney }, 1000);
    setOnline(false);
    expect(await fetchDetail("SYD", { cache })).toMatchObject({
      value: sydney,
      fromCache: true,
      savedAt: 1000,
    });
  });

  it("rethrows other failures", async () => {
    setOnline(false);
    await expect(fetchDetail("SYD", { cache })).rejects.toBeInstanceOf(AirportsError);
  });

  it("rejects a body without an airport", async () => {
    respond(200, { airport: null });
    await expect(fetchDetail("SYD", { cache })).rejects.toMatchObject({ kind: "invalid" });
  });
});
