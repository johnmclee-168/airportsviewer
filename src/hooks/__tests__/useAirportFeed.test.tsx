import { act, renderHook, waitFor } from "@testing-library/react";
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
