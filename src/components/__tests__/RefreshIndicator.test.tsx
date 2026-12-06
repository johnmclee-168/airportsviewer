import { act, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { RefreshIndicator } from "../RefreshIndicator";
import { useAirports } from "@/context/AirportsProvider";
import type { Fetched } from "@/lib/airports/v2/client";
import type { AirportPageBody } from "@/lib/airports/v2/types";
import { fakeApi } from "@/test/fakeApi";
import { deferred, renderWithAirports } from "@/test/render";

type Context = ReturnType<typeof useAirports>;
let context: Context;
const capture = (value: Context) => {
  context = value;
};

/** Renders the indicator and hands the provider's context to the test. */
function Probe({ onContext = capture }: { onContext?: (value: Context) => void }) {
  const value = useAirports();
  useEffect(() => {
    onContext(value);
  }, [onContext, value]);
  return <RefreshIndicator />;
}

describe("RefreshIndicator", () => {
  it("is hidden during the first load (the loading screen covers it)", () => {
    const api = fakeApi();
    api.loadPage.mockImplementation(() => new Promise(() => undefined));
    renderWithAirports(<Probe />, { api });
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows while a search replaces the results on screen", async () => {
    const api = fakeApi();
    const search = deferred<Fetched<AirportPageBody>>();
    const real = api.loadPage.getMockImplementation()!;
    api.loadPage.mockImplementation((query, page, signal) =>
      query.q ? search.promise : real(query, page, signal),
    );
    renderWithAirports(<Probe />, { api });
    await waitFor(() => expect(context.feed.getSnapshot().status).toBe("ready"));

    act(() => context.setQuery("syd"));
    expect(
      await screen.findByRole("progressbar", { name: "Searching airports" }),
    ).toBeInTheDocument();
    await act(async () => search.resolve(await real({ q: "syd", type: null, region: null }, 1)));
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows while the loaded pages are refreshed", async () => {
    const api = fakeApi();
    renderWithAirports(<Probe />, { api });
    await waitFor(() => expect(context.feed.getSnapshot().status).toBe("ready"));
    const refresh = deferred<Fetched<AirportPageBody>>();
    api.loadPage.mockImplementationOnce(() => refresh.promise);

    act(() => void context.feed.reload());
    expect(screen.getByRole("progressbar", { name: "Refreshing airports" })).toBeInTheDocument();
    await act(async () =>
      refresh.resolve(await fakeApi().loadPage({ q: "", type: null, region: null }, 1)),
    );
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });
});
