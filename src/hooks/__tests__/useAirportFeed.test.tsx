import { act, renderHook, waitFor } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { useAirportDetail, useFeedSnapshot } from "../useAirportFeed";
import { AirportDetails } from "@/lib/airports/v2/details";
import { AirportFeed } from "@/lib/airports/v2/feed";
import { fakeApi } from "@/test/fakeApi";
import { london, sydney } from "@/test/fixtures";

describe("useFeedSnapshot", () => {
  it("re-renders with each new snapshot", async () => {
    const api = fakeApi();
    const feed = new AirportFeed((page, signal) =>
      api.loadPage({ q: "", type: null, region: null }, page, signal),
    );
    const { result } = renderHook(() => useFeedSnapshot(feed));
    expect(result.current.status).toBe("loading");
    await act(() => feed.start());
    expect(result.current.status).toBe("ready");
    expect(result.current.items).toHaveLength(3);
  });
});

describe("useAirportDetail", () => {
  it("loads the airport for the code and follows code changes", async () => {
    const api = fakeApi();
    const details = new AirportDetails(api.loadDetail);
    const { result, rerender } = renderHook(({ code }) => useAirportDetail(details, code), {
      initialProps: { code: "SYD" },
    });
    expect(result.current).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current).toMatchObject({ airport: sydney }));

    rerender({ code: "LHR" });
    await waitFor(() => expect(result.current).toMatchObject({ airport: london }));
    expect(api.loadDetail.mock.calls).toEqual([["SYD"], ["LHR"]]);
  });
});

/**
 * Server-renders `ui` (no data yet, like Next.js does), lets data arrive while the
 * page is "still hydrating", then hydrates. Returns the hydration errors React
 * reported and the container, so tests can check the text before and after.
 */
async function hydrateAfterDataArrives(
  ui: React.ReactElement,
  dataArrives: () => Promise<unknown>,
) {
  const container = document.createElement("div");
  container.innerHTML = renderToString(ui);
  const serverText = container.textContent;
  await dataArrives();
  const errors: unknown[] = [];
  await act(async () => {
    hydrateRoot(container, ui, { onRecoverableError: (error) => errors.push(error) });
  });
  return { serverText, clientText: container.textContent, errors };
}

describe("hydration", () => {
  it("useFeedSnapshot renders the server's loading state first, then the loaded pages", async () => {
    const api = fakeApi();
    const feed = new AirportFeed((page, signal) =>
      api.loadPage({ q: "", type: null, region: null }, page, signal),
    );
    function Status() {
      const { status, items } = useFeedSnapshot(feed);
      return <p>{`${status}:${items.length}`}</p>;
    }
    const result = await hydrateAfterDataArrives(<Status />, () => feed.start());
    expect(result.serverText).toBe("loading:0");
    expect(result.errors).toEqual([]);
    expect(result.clientText).toBe("ready:3");
  });

  it("useAirportDetail renders the server's empty state first, then the airport", async () => {
    const details = new AirportDetails(fakeApi().loadDetail);
    function Detail() {
      return <p>{useAirportDetail(details, "SYD")?.status ?? "none"}</p>;
    }
    const result = await hydrateAfterDataArrives(<Detail />, () => details.load("SYD"));
    expect(result.serverText).toBe("none");
    expect(result.errors).toEqual([]);
    expect(result.clientText).toBe("ready");
  });
});
