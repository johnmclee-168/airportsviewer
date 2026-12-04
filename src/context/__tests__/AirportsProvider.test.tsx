import { act, renderHook, waitFor } from "@testing-library/react";
import {
  AirportsProvider,
  SEARCH_DEBOUNCE_MS,
  useAirports,
  type AirportsProviderProps,
} from "../AirportsProvider";
import { AirportsError } from "@/lib/airports/client";
import { BROWSE_QUERY, type FeedQuery, type Fetched } from "@/lib/airports/v2/client";
import { summarize } from "@/lib/airports/v2/normalize";
import type { AirportPageBody } from "@/lib/airports/v2/types";
import { fakeApi, fresh, pageBody, type FakeApi } from "@/test/fakeApi";
import { airports, sydney } from "@/test/fixtures";
import { deferred } from "@/test/render";

function setup(api: FakeApi = fakeApi(), props: Partial<AirportsProviderProps> = {}) {
  const hook = renderHook(() => useAirports(), {
    wrapper: ({ children }) => (
      <AirportsProvider
        loadPage={api.loadPage}
        loadDetail={api.loadDetail}
        searchDelayMs={0}
        {...props}
      >
        {children}
      </AirportsProvider>
    ),
  });
  return { ...hook, api };
}

const snapshot = (result: { current: ReturnType<typeof useAirports> }) =>
  result.current.feed.getSnapshot();
const queries = (api: FakeApi) => api.loadPage.mock.calls.map(([query, page]) => [query, page]);

describe("AirportsProvider", () => {
  it("loads the first page of the whole list on start-up", async () => {
    const { result, api } = setup();
    expect(result.current.feed).toBe(result.current.browseFeed);
    expect(snapshot(result).status).toBe("loading");
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    expect(queries(api)[0]).toEqual([BROWSE_QUERY, 1]);
    expect(snapshot(result).items.map((a) => a.code)).toEqual(["AAB", "LHR", "SYD"]);
    expect(result.current.isUpdating).toBe(false);
  });

  it("switches to a server-side search once its first page has arrived", async () => {
    const api = fakeApi();
    const { result } = setup(api);
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    const browse = result.current.browseFeed;

    const search = deferred<Fetched<AirportPageBody>>();
    api.loadPage.mockImplementationOnce(() => search.promise);
    act(() => result.current.setQuery("  lon "));
    await waitFor(() => expect(result.current.isUpdating).toBe(true));
    expect(result.current.feed).toBe(browse); // the previous results stay on screen
    expect(api.loadPage).toHaveBeenLastCalledWith(
      { q: "lon", type: null, region: null },
      1,
      expect.any(AbortSignal),
    );

    await act(async () =>
      search.resolve(fresh(pageBody(airports.slice(1, 2).map(summarize), 1, 50))),
    );
    expect(result.current.isUpdating).toBe(false);
    expect(result.current.feed).not.toBe(browse);
    expect(snapshot(result).items.map((a) => a.code)).toEqual(["LHR"]);
  });

  it("returns to the already loaded list when the search is cleared", async () => {
    const { result, api } = setup();
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    act(() => result.current.setQuery("syd"));
    await waitFor(() => expect(result.current.feed).not.toBe(result.current.browseFeed));
    const requests = api.loadPage.mock.calls.length;

    act(() => result.current.setQuery(""));
    await waitFor(() => expect(result.current.feed).toBe(result.current.browseFeed));
    expect(api.loadPage).toHaveBeenCalledTimes(requests);
  });

  it("searches with filters", async () => {
    const { result, api } = setup();
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    act(() => result.current.setFilters({ type: "international", region: "EU" }));
    await waitFor(() => expect(snapshot(result).items.map((a) => a.code)).toEqual(["LHR"]));
    expect(queries(api)).toContainEqual([{ q: "", type: "international", region: "EU" }, 1]);
    expect(result.current.filters).toEqual({ type: "international", region: "EU" });
  });

  it("waits for a pause in typing before searching", async () => {
    jest.useFakeTimers();
    try {
      const { result, api } = setup(fakeApi(), { searchDelayMs: 200 });
      await act(async () => undefined);
      act(() => result.current.setQuery("s"));
      act(() => result.current.setQuery("sy"));
      act(() => result.current.setQuery("syd"));
      await act(async () => {
        jest.advanceTimersByTime(199);
      });
      const searched = (q: string) =>
        api.loadPage.mock.calls.some(([query]: [FeedQuery, ...unknown[]]) => query.q === q);
      expect(searched("syd")).toBe(false);
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(searched("syd")).toBe(true);
      expect(searched("s") || searched("sy")).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps the full list when many searches push older feeds out", async () => {
    const { result, api } = setup();
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    const browse = result.current.browseFeed;
    for (let i = 0; i < 14; i++) {
      act(() => result.current.setQuery(`q${i}`));
      await waitFor(() => expect(result.current.isUpdating).toBe(false));
    }
    act(() => result.current.setQuery(""));
    await waitFor(() => expect(result.current.feed).toBe(browse));
    expect(api.loadPage.mock.calls.filter(([query]) => !query.q)).toHaveLength(1);
  });

  it("remembers summaries from loaded pages for the detail page", async () => {
    const { result } = setup();
    expect(result.current.findSummary("syd")).toBeUndefined();
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    expect(result.current.findSummary(" syd ")).toEqual(summarize(sydney));
  });

  it("loads details through the shared store", async () => {
    const { result, api } = setup();
    await act(async () => {
      await result.current.details.load("SYD");
    });
    expect(result.current.details.peek("SYD")).toMatchObject({ status: "ready", airport: sydney });
    expect(api.loadDetail).toHaveBeenCalledWith("SYD");
  });

  it("retries a failed list and failed details when the browser comes back online", async () => {
    const api = fakeApi();
    api.loadPage.mockRejectedValueOnce(new AirportsError("offline"));
    api.loadDetail.mockRejectedValueOnce(new AirportsError("offline"));
    const { result } = setup(api);
    await waitFor(() => expect(snapshot(result).status).toBe("error"));
    await act(async () => {
      await result.current.details.load("SYD");
    });
    expect(result.current.details.peek("SYD")?.status).toBe("error");

    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    expect(result.current.details.peek("SYD")).toBeUndefined();
  });

  it("refreshes stale pages when the browser comes back online", async () => {
    const api = fakeApi();
    api.loadPage.mockImplementationOnce(async (query, page) => ({
      ...(await fakeApi().loadPage(query, page)),
      fromCache: true,
      error: new AirportsError("offline"),
    }));
    const { result } = setup(api);
    await waitFor(() => expect(snapshot(result).stale).not.toBeNull());
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(snapshot(result).stale).toBeNull());
  });

  it("leaves fresh data alone when the browser comes back online", async () => {
    const { result, api } = setup();
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    const calls = api.loadPage.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(api.loadPage).toHaveBeenCalledTimes(calls);
  });

  it("remembers the selected airport and the search text", async () => {
    const { result } = setup();
    act(() => {
      result.current.selectAirport("SYD");
      result.current.setQuery("syd");
    });
    expect(result.current.selectedCode).toBe("SYD");
    expect(result.current.query).toBe("syd");
  });

  it("uses the real v2 client by default", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => pageBody(airports.map(summarize), 1, 50),
    });
    const { result } = renderHook(() => useAirports(), {
      wrapper: ({ children }) => <AirportsProvider>{children}</AirportsProvider>,
    });
    await waitFor(() => expect(snapshot(result).status).toBe("ready"));
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/v2/airports?page=1&pageSize=50",
      expect.any(Object),
    );
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ airport: sydney }),
    });
    await act(async () => {
      await result.current.details.load("SYD");
    });
    expect(global.fetch).toHaveBeenCalledWith("/api/v2/airports/SYD", expect.any(Object));
    expect(SEARCH_DEBOUNCE_MS).toBe(250);
  });

  it("throws a helpful error when used outside the provider", () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderHook(() => useAirports())).toThrow(/within an AirportsProvider/);
    jest.restoreAllMocks();
  });
});
