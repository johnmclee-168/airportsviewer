import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AirportDetailScreen } from "../AirportDetailScreen";
import { useAirports } from "@/context/AirportsProvider";
import { AirportsError } from "@/lib/airports/client";
import type { Airport } from "@/lib/airports/types";
import type { Fetched } from "@/lib/airports/v2/client";
import { fakeApi, fresh } from "@/test/fakeApi";
import { london, sydney } from "@/test/fixtures";
import { deferred, renderWithAirports } from "@/test/render";

jest.mock("next/navigation", () => ({ useParams: jest.fn(), useRouter: jest.fn() }));

const router = { back: jest.fn(), push: jest.fn() };

function visit(code: string) {
  jest.mocked(useParams).mockReturnValue({ code });
  jest.mocked(useRouter).mockReturnValue(router as unknown as ReturnType<typeof useRouter>);
}

/** Pre-selects an airport, as the list does when a row is tapped. */
function SelectThenShow({ code }: { code: string }) {
  const { selectedCode, selectAirport } = useAirports();
  if (selectedCode !== code) {
    selectAirport(code);
    return null;
  }
  return <AirportDetailScreen />;
}

/** Waits until the list's first page is loaded, so summaries are known. */
function AfterListLoads() {
  const { browseFeed } = useAirports();
  const [ready, setReady] = useState(false);
  useEffect(
    () =>
      browseFeed.subscribe(() => {
        if (browseFeed.getSnapshot().status === "ready") setReady(true);
      }),
    [browseFeed],
  );
  return ready ? <AirportDetailScreen /> : null;
}

/** An API whose detail requests the test resolves by hand. */
function slowDetails() {
  const api = fakeApi();
  const request = deferred<Fetched<Airport | null>>();
  api.loadDetail.mockImplementation(() => request.promise);
  return { api, request };
}

describe("AirportDetailScreen", () => {
  beforeEach(() => jest.clearAllMocks());

  it("loads the airport from the detail API", async () => {
    visit("syd");
    const { api } = renderWithAirports(<AirportDetailScreen />);
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "Sydney (Kingsford Smith)",
    );
    expect(screen.getByRole("region", { name: "Currency" })).toHaveTextContent("AUD");
    expect(api.loadDetail).toHaveBeenCalledWith("SYD");
  });

  it("shows a loader for a deep link to an airport the list hasn't loaded", async () => {
    visit("LHR");
    const { api, request } = slowDetails();
    api.loadPage.mockImplementation(() => new Promise(() => undefined));
    renderWithAirports(<AirportDetailScreen />, { api });
    expect(screen.getByRole("status")).toHaveTextContent(/loading airport/i);
    await act(async () => request.resolve(fresh(london)));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("London (Heathrow)");
  });

  it("shows the list summary at once while the details load", async () => {
    visit("SYD");
    const { api, request } = slowDetails();
    renderWithAirports(<AfterListLoads />, { api });
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "Sydney (Kingsford Smith)",
    );
    expect(screen.getByRole("status", { name: "Loading airport details" })).toBeInTheDocument();
    await act(async () => request.resolve(fresh(sydney)));
    expect(screen.getByRole("region", { name: "Timezone" })).toBeInTheDocument();
  });

  it("keeps the summary and offers a retry when the details can't load", async () => {
    const user = userEvent.setup();
    visit("SYD");
    const api = fakeApi();
    api.loadDetail.mockRejectedValueOnce(new AirportsError("offline"));
    renderWithAirports(<AfterListLoads />, { api });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Details aren’t saved for offline use",
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Sydney");

    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByRole("region", { name: "Location" })).toBeInTheDocument();
  });

  it("shows the full error state when there is no summary either", async () => {
    const user = userEvent.setup();
    visit("SYD");
    const api = fakeApi();
    api.loadPage.mockImplementation(() => new Promise(() => undefined));
    api.loadDetail.mockRejectedValueOnce(new AirportsError("timeout"));
    renderWithAirports(<AirportDetailScreen />, { api });
    expect(await screen.findByRole("alert")).toHaveTextContent(/taking too long/i);
    await user.click(screen.getByRole("button", { name: /all airports/i }));
    expect(router.push).toHaveBeenCalledWith("/");

    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Sydney");
  });

  it("shows a not-found state for unknown codes", async () => {
    const user = userEvent.setup();
    visit("XYZ");
    renderWithAirports(<AirportDetailScreen />);
    expect(await screen.findByRole("heading", { name: /airport not found/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /back to airports/i }));
    expect(router.push).toHaveBeenCalledWith("/");
  });

  it("goes back in history when the user came from the list", async () => {
    const user = userEvent.setup();
    visit("SYD");
    renderWithAirports(<SelectThenShow code="SYD" />);
    await user.click(await screen.findByRole("button", { name: /back to airports/i }));
    expect(router.back).toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("navigates to the list when opened from a deep link, and marks the airport selected", async () => {
    const user = userEvent.setup();
    visit("SYD");
    let selected: string | null = null;
    function Spy({ onSelected }: { onSelected: (code: string | null) => void }) {
      const { selectedCode } = useAirports();
      useEffect(() => {
        onSelected(selectedCode);
      }, [onSelected, selectedCode]);
      return <AirportDetailScreen />;
    }
    renderWithAirports(<Spy onSelected={(code) => (selected = code)} />);
    await user.click(await screen.findByRole("button", { name: /back to airports/i }));
    expect(router.push).toHaveBeenCalledWith("/");
    expect(router.back).not.toHaveBeenCalled();
    await waitFor(() => expect(selected).toBe("SYD"));
  });

  it("treats a missing code parameter as an unknown airport", async () => {
    jest.mocked(useParams).mockReturnValue({});
    jest.mocked(useRouter).mockReturnValue(router as unknown as ReturnType<typeof useRouter>);
    renderWithAirports(<AirportDetailScreen />);
    expect(await screen.findByRole("heading", { name: /airport not found/i })).toBeInTheDocument();
  });
});
