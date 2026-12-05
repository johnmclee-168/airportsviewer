import { StrictMode } from "react";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { AirportsProvider, useAirportsStore, useAirportsStoreApi } from "../AirportsProvider";
import { selectStatus } from "@/stores/airportsStore";
import { airports } from "@/test/fixtures";
import { deferred } from "@/test/render";
import { AirportsError } from "@/lib/airports/client";
import type { Airport } from "@/lib/airports/types";

/** Whole store plus the derived status, as one value the tests can assert on. */
function useAirportsView() {
  const state = useAirportsStore((s) => s);
  const status = useAirportsStore(selectStatus);
  return { ...state, status };
}
function setup(loader: (signal: AbortSignal) => Promise<Airport[]>) {
  return renderHook(() => useAirportsView(), {
    wrapper: ({ children }) => <AirportsProvider loader={loader}>{children}</AirportsProvider>,
  });
}

describe("AirportsProvider", () => {
  it("starts loading and then exposes the airports", async () => {
    const request = deferred<Airport[]>();
    const { result } = setup(() => request.promise);
    expect(result.current.status).toBe("loading");

    await act(async () => request.resolve(airports));
    expect(result.current.status).toBe("success");
    expect(result.current.airports).toEqual(airports);
  });

  it("exposes a typed error when loading fails", async () => {
    const { result } = setup(() => Promise.reject(new AirportsError("server", "HTTP 503", 503)));
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toMatchObject({ kind: "server", status: 503 });
  });

  it("wraps unexpected errors into an AirportsError", async () => {
    const { result } = setup(() => Promise.reject(new Error("kaboom")));
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toBeInstanceOf(AirportsError);
    expect(result.current.error?.detail).toBe("kaboom");
  });

  it("retries automatically when the browser comes back online", async () => {
    const loader = jest
      .fn<Promise<Airport[]>, [AbortSignal]>()
      .mockRejectedValueOnce(new AirportsError("offline"))
      .mockResolvedValueOnce(airports);
    const { result } = setup(loader);
    await waitFor(() => expect(result.current.status).toBe("error"));

    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(result.current.status).toBe("success"));
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("reload() retries the request", async () => {
    const loader = jest
      .fn<Promise<Airport[]>, [AbortSignal]>()
      .mockRejectedValueOnce(new Error("fail"))
      .mockResolvedValueOnce(airports);
    const { result } = setup(loader);
    await waitFor(() => expect(result.current.status).toBe("error"));

    act(() => result.current.reload());
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("success"));
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("remembers the selected airport and search query", async () => {
    const { result } = setup(async () => airports);
    await waitFor(() => expect(result.current.status).toBe("success"));
    act(() => {
      result.current.selectAirport("SYD");
      result.current.setQuery("syd");
    });
    expect(result.current.selectedCode).toBe("SYD");
    expect(result.current.query).toBe("syd");
  });

  it("throws a helpful error when used outside the provider", () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderHook(() => useAirportsView())).toThrow(/within an AirportsProvider/);
    jest.restoreAllMocks();
  });

  it("throws the same error from useAirportsStoreApi outside the provider", () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderHook(() => useAirportsStoreApi())).toThrow(/within an AirportsProvider/);
    jest.restoreAllMocks();
  });

  it("re-renders only the components whose selected slice changed", async () => {
    const fetchingRendered = jest.fn();
    const queryRendered = jest.fn();
    function FetchingProbe() {
      const isFetching = useAirportsStore((s) => s.isFetching);
      fetchingRendered();
      return <p>fetching: {String(isFetching)}</p>;
    }
    function QueryProbe() {
      const query = useAirportsStore((s) => s.query);
      const setQuery = useAirportsStore((s) => s.setQuery);
      queryRendered();
      return (
        <button type="button" onClick={() => setQuery(query + "s")}>
          query: {query}
        </button>
      );
    }
    render(
      <AirportsProvider loader={async () => airports}>
        <FetchingProbe />
        <QueryProbe />
      </AirportsProvider>,
    );
    await screen.findByText("fetching: false");
    fetchingRendered.mockClear();
    queryRendered.mockClear();

    act(() => screen.getByRole("button").click());
    expect(screen.getByRole("button")).toHaveTextContent("query: s");
    expect(queryRendered).toHaveBeenCalledTimes(1);
    expect(fetchingRendered).not.toHaveBeenCalled();
  });

  it("lets only the latest load write to the store under Strict Mode", async () => {
    const first = deferred<Airport[]>();
    const second = deferred<Airport[]>();
    const loader = jest
      .fn<Promise<Airport[]>, [AbortSignal]>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    function Count() {
      const count = useAirportsStore((s) => s.airports.length);
      return <p>count: {count}</p>;
    }
    render(
      <StrictMode>
        <AirportsProvider loader={loader}>
          <Count />
        </AirportsProvider>
      </StrictMode>,
    );
    // Strict Mode mounts, unmounts and remounts: the first load is aborted.
    expect(loader).toHaveBeenCalledTimes(2);
    expect(loader.mock.calls[0][0].aborted).toBe(true);

    await act(async () => first.resolve([airports[0]]));
    expect(screen.getByText("count: 0")).toBeInTheDocument();
    await act(async () => second.resolve(airports));
    expect(screen.getByText(`count: ${airports.length}`)).toBeInTheDocument();
  });

  it("aborts the in-flight load and stops listening for 'online' on unmount", async () => {
    const loader = jest.fn<Promise<Airport[]>, [AbortSignal]>(() => new Promise(() => {}));
    const { unmount } = setup(loader);
    unmount();
    expect(loader.mock.calls[0][0].aborted).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
