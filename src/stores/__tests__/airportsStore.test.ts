/**
 * Unit tests for the vanilla airports store: no React, no DOM rendering — the
 * store is created, driven through its actions and asserted via getState().
 */
import { memoryStore, type AirportsStore } from "@/lib/airports/cache";
import { AirportsError } from "@/lib/airports/client";
import type { Airport } from "@/lib/airports/types";
import { airports, sydney } from "@/test/fixtures";
import { deferred } from "@/test/render";
import {
  createAirportsStore,
  initialAirportsData,
  selectHasFailure,
  selectStatus,
  type AirportsData,
} from "../airportsStore";

/** Let pending promise callbacks (cache read, loader settle) run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function seeded(data: Airport[], savedAt: number): Promise<AirportsStore> {
  const cache = memoryStore();
  await cache.write(data, savedAt);
  return cache;
}

describe("selectStatus", () => {
  const data = (patch: Partial<AirportsData>): AirportsData => ({
    ...initialAirportsData,
    ...patch,
  });

  it("is loading before anything is known", () => {
    expect(selectStatus(initialAirportsData)).toBe("loading");
  });

  it("is success when airports are present or a source is known", () => {
    expect(selectStatus(data({ airports }))).toBe("success");
    expect(selectStatus(data({ dataSource: "network" }))).toBe("success");
  });

  it("is error only when a load failed with nothing to show", () => {
    expect(selectStatus(data({ error: new AirportsError("server") }))).toBe("error");
    expect(selectStatus(data({ airports, error: new AirportsError("server") }))).toBe("success");
  });
});

describe("selectHasFailure", () => {
  it("reports either kind of failure", () => {
    expect(selectHasFailure(initialAirportsData)).toBe(false);
    expect(selectHasFailure({ ...initialAirportsData, error: new AirportsError("server") })).toBe(
      true,
    );
    expect(
      selectHasFailure({ ...initialAirportsData, refreshError: new AirportsError("offline") }),
    ).toBe(true);
  });
});

describe("createAirportsStore", () => {
  it("starts with the initial data and does nothing until load() is called", () => {
    const loader = jest.fn<Promise<Airport[]>, [AbortSignal]>();
    const store = createAirportsStore({ loader, cache: memoryStore() });
    expect(store.getState()).toMatchObject(initialAirportsData);
    expect(store.getInitialState()).toMatchObject(initialAirportsData);
    expect(loader).not.toHaveBeenCalled();
  });

  it("defaults to the real fetchAirports loader", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const originalFetch = global.fetch;
    global.fetch = fetchMock;
    try {
      const store = createAirportsStore({ cache: memoryStore() });
      store.getState().load();
      await flush();
      await flush();
      expect(fetchMock).toHaveBeenCalledWith("/api/airports", expect.anything());
      expect(store.getState().error).toBeInstanceOf(AirportsError);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("loads from the network and saves the result to the cache", async () => {
    const cache = memoryStore();
    const store = createAirportsStore({ loader: async () => airports, cache });
    store.getState().load();
    await flush();

    expect(store.getState()).toMatchObject({
      airports,
      dataSource: "network",
      isFetching: false,
      error: null,
    });
    expect((await cache.read())?.airports).toEqual(airports);
  });

  it("shows the cached copy first, then replaces it with network data", async () => {
    const request = deferred<Airport[]>();
    const store = createAirportsStore({
      loader: () => request.promise,
      cache: await seeded([sydney], 1000),
    });
    store.getState().load();
    await flush();
    expect(store.getState()).toMatchObject({
      airports: [sydney],
      dataSource: "cache",
      savedAt: 1000,
      isFetching: true,
    });

    request.resolve(airports);
    await flush();
    expect(store.getState()).toMatchObject({ airports, dataSource: "network" });
  });

  it("does not put a cached copy over data that is already on screen", async () => {
    const cache = memoryStore();
    const loader = jest
      .fn<Promise<Airport[]>, [AbortSignal]>()
      .mockResolvedValueOnce(airports)
      .mockReturnValueOnce(new Promise(() => {}));
    const store = createAirportsStore({ loader, cache });
    store.getState().load();
    await flush();
    await cache.write([sydney], 1);

    store.getState().reload();
    await flush();
    expect(store.getState()).toMatchObject({ airports, dataSource: "network" });
  });

  it("falls back to the cache when the network fails, flagging the refresh error", async () => {
    const store = createAirportsStore({
      loader: () => Promise.reject(new AirportsError("offline")),
      cache: await seeded(airports, 1000),
    });
    store.getState().load();
    await flush();

    const state = store.getState();
    expect(selectStatus(state)).toBe("success");
    expect(state.error).toBeNull();
    expect(state.refreshError?.kind).toBe("offline");
    expect(state.isFetching).toBe(false);
  });

  it("holds a blocking, typed error when there is nothing to fall back to", async () => {
    const store = createAirportsStore({
      loader: () => Promise.reject(new Error("kaboom")),
      cache: memoryStore(),
    });
    store.getState().load();
    await flush();

    const state = store.getState();
    expect(selectStatus(state)).toBe("error");
    expect(state.error).toBeInstanceOf(AirportsError);
    expect(state.error?.detail).toBe("kaboom");
    expect(state.refreshError).toBeNull();
  });

  it("reload() clears the blocking error, so the status returns to loading", async () => {
    const loader = jest
      .fn<Promise<Airport[]>, [AbortSignal]>()
      .mockRejectedValueOnce(new AirportsError("server"))
      .mockResolvedValueOnce(airports);
    const store = createAirportsStore({ loader, cache: memoryStore() });
    store.getState().load();
    await flush();
    expect(selectStatus(store.getState())).toBe("error");

    store.getState().reload();
    expect(selectStatus(store.getState())).toBe("loading");
    expect(store.getState().isFetching).toBe(true);
    await flush();
    expect(selectStatus(store.getState())).toBe("success");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("ignores results from a load that a newer load replaced", async () => {
    const first = deferred<Airport[]>();
    const second = deferred<Airport[]>();
    const loader = jest
      .fn<Promise<Airport[]>, [AbortSignal]>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const store = createAirportsStore({ loader, cache: memoryStore() });

    store.getState().load();
    store.getState().load();
    expect(loader.mock.calls[0][0].aborted).toBe(true);

    first.resolve([sydney]);
    await flush();
    expect(store.getState().airports).toEqual([]);

    second.resolve(airports);
    await flush();
    expect(store.getState().airports).toEqual(airports);
  });

  it("ignores a failure from a load that a newer load replaced", async () => {
    const first = deferred<Airport[]>();
    const loader = jest
      .fn<Promise<Airport[]>, [AbortSignal]>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(new Promise(() => {}));
    const store = createAirportsStore({ loader, cache: memoryStore() });
    store.getState().load();
    store.getState().load();

    first.reject(new AirportsError("server"));
    await flush();
    expect(store.getState().error).toBeNull();
    expect(store.getState().isFetching).toBe(true);
  });

  it("does not apply a failure if the load is cancelled while the cache is read", async () => {
    const read = deferred<null>();
    const cache: AirportsStore = { ...memoryStore(), read: () => read.promise };
    const store = createAirportsStore({
      loader: () => Promise.reject(new AirportsError("server")),
      cache,
    });
    store.getState().load();
    await flush(); // The loader has failed and is now waiting for the cache read.
    store.getState().cancel();
    read.resolve(null);
    await flush();
    expect(store.getState().error).toBeNull();
  });

  it("cancel() aborts the request and drops any cached copy that arrives later", async () => {
    const loader = jest.fn<Promise<Airport[]>, [AbortSignal]>(() => new Promise(() => {}));
    const store = createAirportsStore({ loader, cache: await seeded(airports, 1000) });
    store.getState().load();
    store.getState().cancel();
    await flush();

    expect(loader.mock.calls[0][0].aborted).toBe(true);
    expect(store.getState().dataSource).toBeNull();
    // Cancelling twice (or before any load) is harmless.
    expect(() => store.getState().cancel()).not.toThrow();
  });

  describe("recover()", () => {
    it("reloads after a failure", async () => {
      const loader = jest
        .fn<Promise<Airport[]>, [AbortSignal]>()
        .mockRejectedValueOnce(new AirportsError("offline"))
        .mockResolvedValueOnce(airports);
      const store = createAirportsStore({ loader, cache: memoryStore() });
      store.getState().load();
      await flush();

      store.getState().recover();
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
      expect(selectStatus(store.getState())).toBe("success");
    });

    it("does nothing when the last load succeeded", async () => {
      const loader = jest.fn<Promise<Airport[]>, [AbortSignal]>(async () => airports);
      const store = createAirportsStore({ loader, cache: memoryStore() });
      store.getState().load();
      await flush();

      store.getState().recover();
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it("does not restart a retry that is already in flight", async () => {
      const retry = deferred<Airport[]>();
      const loader = jest
        .fn<Promise<Airport[]>, [AbortSignal]>()
        .mockRejectedValueOnce(new AirportsError("offline"))
        .mockReturnValueOnce(retry.promise);
      const store = createAirportsStore({ loader, cache: await seeded(airports, 1) });
      store.getState().load();
      await flush();
      store.getState().reload(); // refreshError is still set while this runs.

      store.getState().recover();
      expect(loader).toHaveBeenCalledTimes(2);
      expect(loader.mock.calls[1][0].aborted).toBe(false);
    });
  });

  it("remembers the selected airport and search text", () => {
    const store = createAirportsStore({ loader: async () => airports, cache: memoryStore() });
    store.getState().selectAirport("SYD");
    store.getState().setQuery("syd");
    expect(store.getState()).toMatchObject({ selectedCode: "SYD", query: "syd" });
    store.getState().selectAirport(null);
    expect(store.getState().selectedCode).toBeNull();
  });

  it("notifies subscribers with the new and previous state", () => {
    const store = createAirportsStore({ loader: async () => airports, cache: memoryStore() });
    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);
    store.getState().setQuery("mel");
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ query: "mel" }),
      expect.objectContaining({ query: "" }),
    );
    unsubscribe();
  });
});
