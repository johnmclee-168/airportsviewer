import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConnectivityBanner } from "../ConnectivityBanner";
import { AirportsError } from "@/lib/airports/client";
import { BROWSE_QUERY, type Fetched } from "@/lib/airports/v2/client";
import type { AirportPageBody } from "@/lib/airports/v2/types";
import { fakeApi } from "@/test/fakeApi";
import { deferred, renderWithAirports } from "@/test/render";

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
}

/** An API whose first list page comes from the offline cache, saved `minutesAgo`. */
async function cachedFirstPage(minutesAgo: number) {
  const api = fakeApi();
  const page = await fakeApi().loadPage(BROWSE_QUERY, 1);
  api.loadPage.mockResolvedValueOnce({
    ...page,
    fromCache: true,
    savedAt: Date.now() - minutesAgo * 60_000,
    error: new AirportsError("server"),
  });
  return api;
}

afterEach(() => setOnline(true));

describe("ConnectivityBanner", () => {
  it("renders nothing when online with fresh data", async () => {
    const { container, api } = renderWithAirports(<ConnectivityBanner />);
    await waitFor(() => expect(api.loadPage).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("explains that saved airports are shown when the network failed", async () => {
    renderWithAirports(<ConnectivityBanner />, { api: await cachedFirstPage(5) });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Couldn't refresh airports. Showing airports saved 5 minutes ago.",
    );
  });

  it("lets the user retry, showing progress until fresh data arrives", async () => {
    const user = userEvent.setup();
    const api = await cachedFirstPage(5);
    renderWithAirports(<ConnectivityBanner />, { api });
    const retry = await screen.findByRole("button", { name: "Retry" });

    const refresh = deferred<Fetched<AirportPageBody>>();
    const real = fakeApi().loadPage;
    api.loadPage.mockImplementationOnce(() => refresh.promise);
    await user.click(retry);
    expect(screen.getByRole("button", { name: "Retrying…" })).toBeDisabled();

    await act(async () => refresh.resolve(await real(BROWSE_QUERY, 1)));
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });

  it("shows an offline notice with the age of the list on screen", async () => {
    const { api } = renderWithAirports(<ConnectivityBanner />);
    await waitFor(() => expect(api.loadPage).toHaveBeenCalled());
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event("offline"));
    });
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent(/you're offline/i);
    expect(banner).toHaveTextContent(/showing airports saved just now/i);
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  });

  it("says only that the device is offline before anything has loaded", async () => {
    setOnline(false);
    const api = fakeApi();
    api.loadPage.mockImplementation(() => new Promise(() => undefined));
    renderWithAirports(<ConnectivityBanner />, { api });
    expect(await screen.findByRole("status")).toHaveTextContent(/^You're offline\.$/);
  });
});
