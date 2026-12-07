import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { AirportList } from "../AirportList";
import { useAirports } from "@/context/AirportsProvider";
import { airports } from "@/test/fixtures";
import { deferred, renderWithAirports } from "@/test/render";
import { AirportsError } from "@/lib/airports/client";
import type { Airport } from "@/lib/airports/types";

jest.mock("next/link", () => jest.requireActual("@/test/mockNextLink"));

function manyAirports(count: number): Airport[] {
  return Array.from({ length: count }, (_, i) => ({
    ...airports[0],
    code: `A${String(i).padStart(4, "0")}`,
    name: `Airport ${String(i).padStart(4, "0")}`,
  }));
}

describe("AirportList", () => {
  it("shows a loading state while airports are fetched", () => {
    const request = deferred<Airport[]>();
    renderWithAirports(<AirportList />, { loader: () => request.promise });
    expect(screen.getByRole("status")).toHaveTextContent(/loading airports/i);
  });

  it("lists every airport with its name and country", async () => {
    renderWithAirports(<AirportList />);
    const list = await screen.findByRole("list", { name: "Airports" });
    const rows = within(list).getAllByRole("link");
    expect(rows).toHaveLength(3);
    expect(rows[2]).toHaveTextContent("Sydney (Kingsford Smith)");
    expect(rows[2]).toHaveTextContent("Australia");
    expect(screen.getByText("3 airports")).toBeInTheDocument();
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
    expect(sydney).not.toHaveAttribute("aria-current");
    await user.click(sydney);

    expect(sydney).toHaveAttribute("aria-current", "true");

    await user.click(screen.getByRole("link", { name: /london/i }));
    expect(sydney).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: /london/i })).toHaveAttribute("aria-current", "true");
  });

  it("filters the list as the user types and can clear the search", async () => {
    const user = userEvent.setup();
    renderWithAirports(<AirportList />);
    await user.type(await screen.findByRole("searchbox"), "heathrow");

    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "Airports" })).getAllByRole("link"),
      ).toHaveLength(1),
    );
    expect(screen.getByText("1 of 3")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /clear search/i }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "Airports" })).getAllByRole("link"),
      ).toHaveLength(3),
    );
  });

  it("shows an empty state when nothing matches", async () => {
    const user = userEvent.setup();
    renderWithAirports(<AirportList />);
    await user.type(await screen.findByRole("searchbox"), "atlantis");
    expect(await screen.findByText(/no airports match/i)).toBeInTheDocument();
  });

  describe("with thousands of airports", () => {
    // jsdom has no layout: rows are 4rem = 64px (default 16px root font) and the
    // viewport is window.innerHeight (768px) tall, i.e. 12 visible rows + overscan.
    const many = manyAirports(5000);
    let scrollTo: jest.SpyInstance;

    beforeEach(() => {
      scrollTo = jest.spyOn(window, "scrollTo").mockImplementation(() => {});
    });
    afterEach(() => {
      scrollTo.mockRestore();
    });

    function renderedCodes(): string[] {
      const list = screen.getByRole("list", { name: "Airports" });
      return within(list)
        .getAllByRole("link")
        .map((link) => link.getAttribute("data-code") ?? "");
    }

    it("only mounts the rows near the viewport", async () => {
      renderWithAirports(<AirportList />, { loader: async () => many });
      const list = await screen.findByRole("list", { name: "Airports" });

      expect(renderedCodes().length).toBeLessThan(30);
      expect(renderedCodes()[0]).toBe("A0000");
      // The list is as tall as all rows, so the page scrolls normally.
      expect(list).toHaveStyle({ height: `${5000 * 4}rem` });
      expect(within(list).getAllByRole("listitem")[0]).toHaveAttribute("aria-setsize", "5000");
    });

    it("renders the rows that scroll into view", async () => {
      renderWithAirports(<AirportList />, { loader: async () => many });
      const list = await screen.findByRole("list", { name: "Airports" });

      // Scrolled 1,000 rows down: the list's top is 64,000px above the viewport.
      jest.spyOn(list, "getBoundingClientRect").mockReturnValue({ top: -64_000 } as DOMRect);
      act(() => {
        fireEvent.scroll(window);
      });

      const codes = renderedCodes();
      expect(codes).toContain("A1000");
      expect(codes).not.toContain("A0000");
      expect(codes.length).toBeLessThan(40);
    });

    it("restores a remembered airport far down the list without rendering the rows above it", async () => {
      // As after a deep link to /airports/A4500 followed by "All airports".
      function ReturnToList() {
        const { status, selectAirport } = useAirports();
        const [ready, setReady] = useState(false);
        useEffect(() => {
          selectAirport("A4500");
          setReady(true);
        }, [selectAirport]);
        return ready && status === "success" ? <AirportList /> : null;
      }
      renderWithAirports(<ReturnToList />, { loader: async () => many });
      await screen.findByRole("list", { name: "Airports" });

      // Scrolled so row 4,500 is centred: 4500 * 64 - (768 - 64) / 2.
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 4500 * 64 - 352 }));
      // Before the fix this rendered 4,525 rows (every row up to the selection).
      expect(renderedCodes().length).toBeLessThan(40);
    });
  });

  it("shows the error and lets the user retry", async () => {
    const user = userEvent.setup();
    const loader = jest
      .fn<Promise<Airport[]>, [AbortSignal]>()
      .mockRejectedValueOnce(new AirportsError("server", "HTTP 503", 503))
      .mockResolvedValueOnce(airports);
    renderWithAirports(<AirportList />, { loader });

    expect(await screen.findByRole("alert")).toHaveTextContent(/airports are unavailable/i);
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByRole("list", { name: "Airports" })).toBeInTheDocument();
  });
});
