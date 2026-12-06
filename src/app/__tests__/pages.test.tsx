import { render, screen } from "@testing-library/react";
import Home from "../page";
import NotFound from "../not-found";

jest.mock("next/link", () => jest.requireActual("@/test/mockNextLink"));
jest.mock("@/components/AirportList", () => ({
  AirportList: () => <p>airport list</p>,
}));

describe("Home page (/)", () => {
  it("renders the airport list", () => {
    render(<Home />);
    expect(screen.getByText("airport list")).toBeInTheDocument();
  });
});

describe("404 page", () => {
  it("explains the page doesn't exist and links back to the list", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to airports" })).toHaveAttribute("href", "/");
  });
});
