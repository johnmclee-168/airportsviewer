import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AirportList, countLabel, PREFETCH_MARGIN } from "../AirportList";
import { HOVER_INTENT_MS } from "../AirportListItem";
import { useAirports } from "@/context/AirportsProvider";
import { AirportsError } from "@/lib/airports/client";
import type { Fetched } from "@/lib/airports/v2/client";
import type { AirportPageBody } from "@/lib/airports/v2/types";
import { fakeApi, manyAirports } from "@/test/fakeApi";
import { deferred, renderWithAirports } from "@/test/render";

jest.mock("next/link", () => jest.requireActual("@/test/mockNextLink"));

/** Controllable IntersectionObserver: tests decide when the sentinel is "near". */
class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  disconnected = false;
  observed: Element[] = [];
  constructor(
    readonly callback: IntersectionObserverCallback,
    readonly options?: IntersectionObserverInit,
  ) {
    MockIntersectionObserver.instances.push(this);
  }
  observe(element: Element) {
    this.observed.push(element);
  }
  disconnect() {
    this.disconnected = true;
  }
  static latest() {
    return this.instances.filter((io) => !io.disconnected).at(-1);
  }
}

/** Simulates the user scrolling the end of the list into the prefetch margin. */
function scrollNearEnd(isIntersecting = true) {
  const observer = MockIntersectionObserver.latest()!;
  act(() => {
    observer.callback(
      [{ isIntersecting } as IntersectionObserverEntry],
      observer as unknown as IntersectionObserver,
    );
  });
}

const rows = () => within(screen.getByRole("list", { name: "Airports" })).getAllByRole("link");

beforeEach(() => {
  MockIntersectionObserver.instances = [];
  Object.defineProperty(window, "IntersectionObserver", {
    configurable: true,
    writable: true,
    value: MockIntersectionObserver,
  });
});
afterEach(() => {
  delete (window as { IntersectionObserver?: unknown }).IntersectionObserver;
});

describe("countLabel", () => {
  it("counts the full list, or a search against it", () => {
    expect(countLabel(7189, null)).toBe("7,189 airports");
    expect(countLabel(12, 7189)).toBe("12 of 7,189");
  });
});

describe("AirportList", () => {
  it("shows the loading screen until the first page arrives", async () => {
    const api = fakeApi();
    const page = deferred<Fetched<AirportPageBody>>();
    api.loadPage.mockImplementationOnce(() => page.promise);
    renderWithAirports(<AirportList />, { api });
    expect(screen.getByRole("status")).toHaveTextContent(/loading airports/i);
    await act(async () =>
      page.resolve(await fakeApi().loadPage({ q: "", type: null, region: null }, 1)),
    );
    expect(rows()).toHaveLength(3);
  });

  it("lists the airports with name and country, and the total", async () => {
    renderWithAirports(<AirportList />);
    expect(await screen.findByText("3 airports")).toBeInTheDocument();
    expect(rows()[2]).toHaveTextContent("Sydney (Kingsford Smith)");
    expect(rows()[2]).toHaveTextContent("Australia");
    expect(screen.queryByTestId("load-more")).not.toBeInTheDocument();
    expect(screen.queryByTestId("end-of-list")).not.toBeInTheDocument();
  });

  it("links each airport to its detail page", async () => {
    renderWithAirports(<AirportList />);
    expect(await screen.findByRole("link", { name: /sydney/i })).toHaveAttribute(
      "href",
      "/airports/SYD",
    );
  });

  it("highlights the airport that was tapped", async () => {
    const user = userEvent.setup();
    renderWithAirports(<AirportList />);
    const sydney = await screen.findByRole("link", { name: /sydney/i });
    await user.click(sydney);
    expect(sydney).toHaveAttribute("aria-current", "true");
    await user.click(screen.getByRole("link", { name: /london/i }));
    expect(sydney).not.toHaveAttribute("aria-current");
  });

  describe("infinite scroll", () => {
    const api = () => fakeApi(manyAirports(120));

    it("loads pages as the end of the list comes near, reading one page ahead", async () => {
      const { api: server } = renderWithAirports(<AirportList />, { api: api() });
      await waitFor(() => expect(rows()).toHaveLength(50));
      expect(screen.getByText("120 airports")).toBeInTheDocument();
      // Page 2 is already downloading before the user scrolls.
      await waitFor(() => expect(server.loadPage).toHaveBeenCalledTimes(2));
      expect(MockIntersectionObserver.latest()?.options?.rootMargin).toBe(PREFETCH_MARGIN);

      scrollNearEnd(false); // not near yet: nothing happens
      expect(rows()).toHaveLength(50);

      scrollNearEnd();
      await waitFor(() => expect(rows()).toHaveLength(100));
      scrollNearEnd();
      await waitFor(() => expect(rows()).toHaveLength(120));
      expect(screen.getByTestId("end-of-list")).toHaveTextContent("That’s all 120 airports.");
      expect(server.loadPage.mock.calls.map(([, page]) => page)).toEqual([1, 2, 3]);
    });

    it("re-arms the observer after each page so a tall screen keeps filling", async () => {
      renderWithAirports(<AirportList />, { api: api() });
      await waitFor(() => expect(rows()).toHaveLength(50));
      const first = MockIntersectionObserver.latest();
      scrollNearEnd();
      await waitFor(() => expect(rows()).toHaveLength(100));
      expect(first?.disconnected).toBe(true);
      expect(MockIntersectionObserver.latest()).not.toBe(first);
    });

    it("offers a Show more button that works without IntersectionObserver", async () => {
      delete (window as { IntersectionObserver?: unknown }).IntersectionObserver;
      const user = userEvent.setup();
      renderWithAirports(<AirportList />, { api: api() });
      await waitFor(() => expect(rows()).toHaveLength(50));
      await user.click(screen.getByRole("button", { name: "Show more (70 remaining)" }));
      await waitFor(() => expect(rows()).toHaveLength(100));
    });

    it("shows progress while a page is on its way", async () => {
      const server = api();
      const page2 = deferred<Fetched<AirportPageBody>>();
      const real = server.loadPage.getMockImplementation()!;
      server.loadPage.mockImplementation((query, page, signal) =>
        page === 2 ? page2.promise : real(query, page, signal),
      );
      renderWithAirports(<AirportList />, { api: server });
      await waitFor(() => expect(rows()).toHaveLength(50));
      scrollNearEnd();
      expect(await screen.findByText("Loading more airports…")).toBeInTheDocument();
      await act(async () => page2.resolve(await real({ q: "", type: null, region: null }, 2)));
      expect(rows()).toHaveLength(100);
      expect(screen.queryByText("Loading more airports…")).not.toBeInTheDocument();
    });

    it("keeps the loaded rows when a page fails, and retries it in place", async () => {
      const user = userEvent.setup();
      const server = api();
      const real = server.loadPage.getMockImplementation()!;
      let failPage2 = true;
      server.loadPage.mockImplementation(async (query, page, signal) => {
        if (page === 2 && failPage2) throw new AirportsError("network");
        return real(query, page, signal);
      });
      renderWithAirports(<AirportList />, { api: server });
      await waitFor(() => expect(rows()).toHaveLength(50));
      scrollNearEnd();
      expect(await screen.findByText(/couldn’t load more airports/i)).toBeInTheDocument();
      expect(rows()).toHaveLength(50);
      // No observer while failed, so it can't retry in a loop.
      expect(MockIntersectionObserver.latest()).toBeUndefined();

      failPage2 = false;
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(rows()).toHaveLength(100));
    });
  });

  describe("search and filters", () => {
    it("searches on the server and shows the count against the total", async () => {
      const user = userEvent.setup();
      const { api } = renderWithAirports(<AirportList />);
      await screen.findByText("3 airports");
      await user.type(screen.getByRole("searchbox"), "heathrow");
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(rows()[0]).toHaveTextContent("London (Heathrow)");
      expect(screen.getByText("1 of 3")).toBeInTheDocument();
      expect(api.loadPage).toHaveBeenCalledWith(
        { q: "heathrow", type: null, region: null },
        1,
        expect.any(AbortSignal),
      );

      await user.click(screen.getByRole("button", { name: /clear search/i }));
      await waitFor(() => expect(rows()).toHaveLength(3));
    });

    it("keeps the previous results, dimmed, while a search loads", async () => {
      const user = userEvent.setup();
      const api = fakeApi();
      const search = deferred<Fetched<AirportPageBody>>();
      const real = api.loadPage.getMockImplementation()!;
      api.loadPage.mockImplementation((query, page, signal) =>
        query.q ? search.promise : real(query, page, signal),
      );
      renderWithAirports(<AirportList />, { api });
      await screen.findByText("3 airports");
      await user.type(screen.getByRole("searchbox"), "lhr");
      await waitFor(() =>
        expect(screen.getByRole("region", { name: "Airports" })).toHaveAttribute(
          "aria-busy",
          "true",
        ),
      );
      expect(rows()).toHaveLength(3);
      await act(async () => search.resolve(await real({ q: "lhr", type: null, region: null }, 1)));
      expect(rows()).toHaveLength(1);
      expect(screen.getByRole("region", { name: "Airports" })).toHaveAttribute(
        "aria-busy",
        "false",
      );
    });

    it("filters by airport type and region", async () => {
      const user = userEvent.setup();
      const { api } = renderWithAirports(<AirportList />);
      await screen.findByText("3 airports");
      await user.click(screen.getByRole("radio", { name: "International" }));
      await waitFor(() => expect(rows()).toHaveLength(2));
      await user.selectOptions(screen.getByRole("combobox", { name: "Region" }), "EU");
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(api.loadPage).toHaveBeenLastCalledWith(
        { q: "", type: "international", region: "EU" },
        1,
        expect.any(AbortSignal),
      );
    });

    it("explains when nothing matches the text or the filters", async () => {
      const user = userEvent.setup();
      renderWithAirports(<AirportList />);
      await screen.findByText("3 airports");
      await user.type(screen.getByRole("searchbox"), "atlantis");
      expect(await screen.findByText("No airports match “atlantis”.")).toBeInTheDocument();
      await user.clear(screen.getByRole("searchbox"));
      await user.click(screen.getByRole("radio", { name: "Regional" }));
      expect(await screen.findByText("No airports match these filters.")).toBeInTheDocument();
    });

    it("shows a failed search below the search box, which stays usable", async () => {
      const user = userEvent.setup();
      const api = fakeApi();
      const real = api.loadPage.getMockImplementation()!;
      let fail = true;
      api.loadPage.mockImplementation(async (query, page, signal) => {
        if (query.q && fail) throw new AirportsError("server", "HTTP 502", 502);
        return real(query, page, signal);
      });
      renderWithAirports(<AirportList />, { api });
      await screen.findByText("3 airports");
      await user.type(screen.getByRole("searchbox"), "syd");
      expect(await screen.findByRole("alert")).toHaveTextContent(/airports are unavailable/i);
      expect(screen.getByRole("searchbox")).toHaveValue("syd");

      fail = false;
      await user.click(screen.getByRole("button", { name: /try again/i }));
      await waitFor(() => expect(rows()).toHaveLength(1));
    });
  });

  it("shows the error and lets the user retry when the list can't load", async () => {
    const user = userEvent.setup();
    const api = fakeApi();
    api.loadPage.mockRejectedValueOnce(new AirportsError("server", "HTTP 503", 503));
    renderWithAirports(<AirportList />, { api });
    expect(await screen.findByRole("alert")).toHaveTextContent(/airports are unavailable/i);
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByRole("list", { name: "Airports" })).toBeInTheDocument();
  });

  it("prefetches an airport's details when its row is hovered", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    jest.useFakeTimers();
    try {
      const { api } = renderWithAirports(<AirportList />);
      const sydney = await screen.findByRole("link", { name: /sydney/i });
      await user.hover(sydney);
      expect(api.loadDetail).not.toHaveBeenCalled();
      await act(async () => {
        jest.advanceTimersByTime(HOVER_INTENT_MS);
      });
      expect(api.loadDetail).toHaveBeenCalledWith("SYD");
    } finally {
      jest.useRealTimers();
    }
  });

  it("scrolls the remembered selection back into view", async () => {
    const scrollIntoView = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    function Selected() {
      const { selectedCode, selectAirport } = useAirports();
      if (selectedCode !== "LHR") selectAirport("LHR");
      return selectedCode ? <AirportList /> : null;
    }
    renderWithAirports(<Selected />);
    await screen.findByText("3 airports");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  });
});
