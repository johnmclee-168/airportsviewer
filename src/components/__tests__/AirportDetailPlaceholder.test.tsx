import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AirportDetailPlaceholder } from "../AirportDetailPlaceholder";
import { AirportsError } from "@/lib/airports/client";
import { summarize } from "@/lib/airports/v2/normalize";
import { london } from "@/test/fixtures";

const summary = summarize(london);

describe("AirportDetailPlaceholder", () => {
  it("shows the summary header with skeleton cards while loading", () => {
    render(<AirportDetailPlaceholder summary={summary} onBack={jest.fn()} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("London (Heathrow)");
    expect(screen.getByText("London, United Kingdom")).toBeInTheDocument();
    expect(screen.getByText("LHR")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading airport details" })).toBeInTheDocument();
    expect(screen.getByRole("article")).toHaveAttribute("aria-busy", "true");
  });

  it("explains an offline failure in plain words and retries", async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    render(
      <AirportDetailPlaceholder
        summary={summary}
        onBack={jest.fn()}
        error={new AirportsError("offline")}
        onRetry={onRetry}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Details aren’t saved for offline use");
    expect(alert).toHaveTextContent(/reconnect/i);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalled();
  });

  it("uses the error's own message for other failures", () => {
    render(
      <AirportDetailPlaceholder
        summary={summary}
        onBack={jest.fn()}
        error={new AirportsError("server")}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Airports are unavailable");
  });

  it("offers both ways back to the list", async () => {
    const user = userEvent.setup();
    const onBack = jest.fn();
    render(<AirportDetailPlaceholder summary={summary} onBack={onBack} />);
    await user.click(screen.getByRole("button", { name: "All airports" }));
    await user.click(screen.getByRole("button", { name: "Back to airports" }));
    expect(onBack).toHaveBeenCalledTimes(2);
  });
});
