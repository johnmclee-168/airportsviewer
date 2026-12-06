import { AirportsError } from "../../client";
import type { Fetched } from "../client";
import { AirportFeed, FeedRegistry, type PageLoader } from "../feed";
import { summarize } from "../normalize";
import type { AirportPageBody, AirportSummary } from "../types";
import { deferred } from "@/test/render";
import { fresh, manyAirports, pageBody } from "@/test/fakeApi";

const PAGE = 2;
const items: AirportSummary[] = manyAirports(5).map(summarize);
const codes = (feed: AirportFeed) => feed.getSnapshot().items.map((a) => a.code);

/** A loader over `items`, 2 per page, as a jest mock. */
function loader(data = items) {
  return jest.fn<ReturnType<PageLoader>, Parameters<PageLoader>>(async (page) =>
    fresh(pageBody(data, page, PAGE)),
  );
}

/** A loader whose responses the test resolves by hand, page by page. */
function manualLoader() {
  const pending = new Map<number, ReturnType<typeof deferred<Fetched<AirportPageBody>>>>();
  const load = jest.fn<ReturnType<PageLoader>, Parameters<PageLoader>>((page, signal) => {
    const request = deferred<Fetched<AirportPageBody>>();
    signal.addEventListener("abort", () =>
      request.reject(new DOMException("aborted", "AbortError")),
    );
    pending.set(page, request);
    return request.promise;
  });
  const respond = async (page: number, result = fresh(pageBody(items, page, PAGE))) => {
    pending.get(page)!.resolve(result);
    await flush();
  };
  const fail = async (page: number, error: unknown) => {
    pending.get(page)!.reject(error);
    await flush();
  };
  return { load, respond, fail };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("AirportFeed", () => {
  it("starts in the loading state and shows the first page", async () => {
    const feed = new AirportFeed(loader());
    expect(feed.getSnapshot()).toMatchObject({ status: "loading", items: [], totalItems: null });
    await feed.start();
    expect(feed.getSnapshot()).toMatchObject({
      status: "ready",
      totalItems: 5,
      hasMore: true,
      pending: null,
      error: null,
      stale: null,
      loadedAt: expect.any(Number),
    });
    expect(codes(feed)).toEqual(["A000", "A001"]);
  });

  it("reads the next page ahead, so loadMore() appends it without another request", async () => {
    const load = loader();
    const feed = new AirportFeed(load);
    await feed.start();
    expect(load.mock.calls.map(([page]) => page)).toEqual([1, 2]);

    await feed.loadMore();
    expect(codes(feed)).toEqual(["A000", "A001", "A002", "A003"]);
    expect(load.mock.calls.map(([page]) => page)).toEqual([1, 2, 3]);

    await feed.loadMore();
    expect(codes(feed)).toHaveLength(5);
    expect(feed.getSnapshot().hasMore).toBe(false);
    expect(load).toHaveBeenCalledTimes(3); // nothing to read ahead after the last page
  });

  it("can turn read-ahead off", async () => {
    const load = loader();
    await new AirportFeed(load, { readAhead: false }).start();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shares one request between concurrent loadMore() calls", async () => {
    const api = manualLoader();
    const feed = new AirportFeed(api.load, { readAhead: false });
    const first = feed.start();
    expect(feed.loadMore()).toBe(first);
    expect(feed.start()).toBe(first);
    expect(feed.getSnapshot().pending).toBe("first");
    await api.respond(1);
    expect(api.load).toHaveBeenCalledTimes(1);

    const second = feed.loadMore();
    expect(feed.getSnapshot().pending).toBe("more");
    expect(feed.loadMore()).toBe(second);
    await api.respond(2);
    expect(codes(feed)).toHaveLength(4);
  });

  it("does nothing when everything is loaded or when started twice", async () => {
    const load = loader(items.slice(0, 2));
    const feed = new AirportFeed(load);
    await feed.start();
    await feed.start();
    await feed.loadMore();
    expect(load).toHaveBeenCalledTimes(1);
    expect(feed.getSnapshot().hasMore).toBe(false);
  });

  it("enters the error state when the first page fails, and retries from loadMore()", async () => {
    const load = loader();
    load.mockRejectedValueOnce(new AirportsError("server", "HTTP 502", 502));
    const feed = new AirportFeed(load, { readAhead: false });
    await feed.start();
    expect(feed.getSnapshot()).toMatchObject({ status: "error", error: { kind: "server" } });

    await feed.start(); // start() does not retry on its own
    expect(load).toHaveBeenCalledTimes(1);

    await feed.loadMore();
    expect(feed.getSnapshot()).toMatchObject({ status: "ready", error: null });
    expect(codes(feed)).toEqual(["A000", "A001"]);
  });

  it("keeps items when a later page fails, and retries that page", async () => {
    const load = loader();
    const feed = new AirportFeed(load, { readAhead: false });
    await feed.start();
    load.mockRejectedValueOnce(new Error("socket hang up"));
    await feed.loadMore();
    expect(feed.getSnapshot()).toMatchObject({
      status: "ready",
      error: { kind: "invalid", detail: "socket hang up" },
    });
    expect(codes(feed)).toHaveLength(2);

    await feed.loadMore();
    expect(feed.getSnapshot().error).toBeNull();
    expect(codes(feed)).toHaveLength(4);
  });

  it("forgets a failed read-ahead so the page is requested again", async () => {
    const load = loader();
    load.mockImplementation(async (page) => {
      if (page === 2 && load.mock.calls.length === 2) throw new AirportsError("network");
      return fresh(pageBody(items, page, PAGE));
    });
    const feed = new AirportFeed(load);
    await feed.start();
    await flush();
    await feed.loadMore();
    expect(codes(feed)).toHaveLength(4);
    expect(load.mock.calls.map(([page]) => page)).toEqual([1, 2, 2, 3]);
  });

  it("marks pages served from the offline cache as stale, keeping the oldest save time", async () => {
    const offline = new AirportsError("offline");
    const load = loader();
    load.mockImplementation(async (page) => ({
      value: pageBody(items, page, PAGE),
      fromCache: page !== 2,
      savedAt: 1000 * page,
      error: page !== 2 ? offline : null,
    }));
    const feed = new AirportFeed(load, { readAhead: false });
    await feed.start();
    expect(feed.getSnapshot().stale).toEqual({ savedAt: 1000, reason: offline });
    await feed.loadMore(); // fresh page 2 does not clear it
    await feed.loadMore(); // page 3 is newer, so the oldest time stays
    expect(feed.getSnapshot().stale).toEqual({ savedAt: 1000, reason: offline });
    expect(feed.getSnapshot().loadedAt).toBe(1000);
  });

  it("skips airports already shown if pages overlap", async () => {
    const load = jest.fn<ReturnType<PageLoader>, Parameters<PageLoader>>(async (page) =>
      fresh({ ...pageBody(items, page, PAGE), airports: items.slice(0, 3) }),
    );
    const feed = new AirportFeed(load, { readAhead: false });
    await feed.start();
    await feed.loadMore();
    expect(codes(feed)).toEqual(["A000", "A001", "A002"]);
  });

  it("reports each page's new airports to onItems", async () => {
    const onItems = jest.fn();
    const feed = new AirportFeed(loader(), { onItems, readAhead: false });
    await feed.start();
    await feed.loadMore();
    expect(onItems.mock.calls.map(([batch]) => batch.map((a: AirportSummary) => a.code))).toEqual([
      ["A000", "A001"],
      ["A002", "A003"],
    ]);
  });

  it("notifies subscribers on every change until they unsubscribe", async () => {
    const feed = new AirportFeed(loader(), { readAhead: false });
    const listener = jest.fn();
    const unsubscribe = feed.subscribe(listener);
    await feed.start();
    expect(listener).toHaveBeenCalledTimes(2); // pending, then ready
    unsubscribe();
    await feed.loadMore();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  describe("reload()", () => {
    it("re-fetches every loaded page together and keeps items on screen meanwhile", async () => {
      const api = manualLoader();
      const feed = new AirportFeed(api.load, { readAhead: false });
      void feed.start();
      await api.respond(1);
      void feed.loadMore();
      await api.respond(2);
      api.load.mockClear();

      const reloading = feed.reload();
      expect(feed.getSnapshot()).toMatchObject({ status: "ready", pending: "refresh" });
      expect(codes(feed)).toHaveLength(4);
      expect(api.load.mock.calls.map(([page]) => page)).toEqual([1, 2]);
      await api.respond(1);
      expect(codes(feed)).toHaveLength(4); // waits for every page
      await api.respond(2);
      await reloading;
      expect(feed.getSnapshot()).toMatchObject({ pending: null, stale: null, hasMore: true });
      expect(feed.getSnapshot().loadedAt).toEqual(expect.any(Number));
      expect(codes(feed)).toEqual(["A000", "A001", "A002", "A003"]);
    });

    it("skips duplicates across the re-fetched pages", async () => {
      const load = loader();
      const feed = new AirportFeed(load, { readAhead: false });
      await feed.start();
      await feed.loadMore();
      load.mockImplementation(async (page) =>
        fresh({ ...pageBody(items, page, PAGE), airports: items.slice(0, 3) }),
      );
      await feed.reload();
      expect(codes(feed)).toEqual(["A000", "A001", "A002"]);
    });

    it("clears the stale marker when fresh data arrives", async () => {
      const load = loader();
      load.mockResolvedValueOnce({
        ...fresh(pageBody(items, 1, PAGE)),
        fromCache: true,
        error: new AirportsError("offline"),
      });
      const feed = new AirportFeed(load, { readAhead: false });
      await feed.start();
      expect(feed.getSnapshot().stale).not.toBeNull();
      await feed.reload();
      expect(feed.getSnapshot().stale).toBeNull();
    });

    it("keeps the items and reports the error when the refresh fails", async () => {
      const load = loader();
      const feed = new AirportFeed(load, { readAhead: false });
      await feed.start();
      load.mockRejectedValueOnce(new AirportsError("timeout"));
      await feed.reload();
      expect(feed.getSnapshot()).toMatchObject({ status: "ready", error: { kind: "timeout" } });
      expect(codes(feed)).toHaveLength(2);
    });

    it("goes back to loading when there was nothing on screen", async () => {
      const api = manualLoader();
      const feed = new AirportFeed(api.load, { readAhead: false });
      void feed.start();
      await api.fail(1, new AirportsError("offline"));
      expect(feed.getSnapshot().status).toBe("error");
      void feed.reload();
      expect(feed.getSnapshot()).toMatchObject({ status: "loading", pending: "first" });
      await api.respond(1);
      expect(feed.getSnapshot().status).toBe("ready");
    });

    it("cancels requests from before the reload and ignores their results", async () => {
      const api = manualLoader();
      const feed = new AirportFeed(api.load, { readAhead: false });
      void feed.start();
      const oldSignal = api.load.mock.calls[0][1];
      void feed.reload();
      expect(oldSignal.aborted).toBe(true);
      await flush();
      expect(feed.getSnapshot().status).toBe("loading"); // the abort was not an error
      await api.respond(1);
      expect(feed.getSnapshot().status).toBe("ready");
    });
  });

  it("stops loading and notifying once disposed", async () => {
    const api = manualLoader();
    const feed = new AirportFeed(api.load);
    const listener = jest.fn();
    feed.subscribe(listener);
    void feed.start();
    const signal = api.load.mock.calls[0][1];
    listener.mockClear();
    feed.dispose();
    expect(signal.aborted).toBe(true);
    await flush();
    await feed.loadMore();
    await feed.reload();
    expect(listener).not.toHaveBeenCalled();
    expect(api.load).toHaveBeenCalledTimes(1);
  });
});

describe("FeedRegistry", () => {
  const create = () => new AirportFeed(loader(), { readAhead: false });

  it("returns the same feed for the same key without starting it", () => {
    const registry = new FeedRegistry((q: string) => q.toLowerCase(), create);
    const feed = registry.get("SYD");
    expect(registry.get("syd")).toBe(feed);
    expect(feed.getSnapshot().pending).toBeNull();
  });

  it("starts a feed when it is used", async () => {
    const registry = new FeedRegistry((q: string) => q, create);
    const feed = registry.use("syd");
    expect(feed.getSnapshot().pending).toBe("first");
    await flush();
    expect(feed.getSnapshot().status).toBe("ready");
  });

  it("keeps 12 feeds by default", () => {
    const registry = new FeedRegistry((q: string) => q, create);
    for (let i = 0; i < 14; i++) registry.use(`q${i}`);
    expect(registry.size).toBe(12);
  });

  it("evicts and disposes the least recently used feeds, never pinned ones", () => {
    const registry = new FeedRegistry((q: string) => q, create, {
      capacity: 2,
      pinned: (key) => key === "all",
    });
    const all = registry.use("all");
    const a = registry.use("a");
    const disposeA = jest.spyOn(a, "dispose");
    registry.use("b");
    expect(registry.size).toBe(2);
    expect(disposeA).toHaveBeenCalled();
    expect(registry.get("all")).toBe(all);
    expect(registry.get("a")).not.toBe(a); // recreated

    registry.use("b");
    expect(registry.size).toBe(2);
  });
});
