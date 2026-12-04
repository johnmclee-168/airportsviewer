import { act, render, screen } from "@testing-library/react";
import { use } from "react";
import AirportPage from "../page";

// The real screen suspends until the URL params resolve; this stand-in does the same.
let resolveParams: (code: string) => void;
const params = new Promise<string>((resolve) => {
  resolveParams = resolve;
});
jest.mock("@/components/AirportDetailScreen", () => ({
  AirportDetailScreen: () => <h1>airport {use(params)}</h1>,
}));

describe("Airport detail page (/airports/[code])", () => {
  it("shows a loader until the screen is ready, then the screen", async () => {
    await act(async () => {
      render(<AirportPage />);
    });
    expect(screen.getByRole("status")).toHaveTextContent(/loading airport/i);
    await act(async () => resolveParams("SYD"));
    // React throttles revealing a Suspense boundary, so wait for it.
    expect(await screen.findByRole("heading", { name: "airport SYD" })).toBeInTheDocument();
  });
});
