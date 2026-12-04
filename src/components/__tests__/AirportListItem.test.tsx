import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AirportListItem, HOVER_INTENT_MS } from "../AirportListItem";
import { summarize } from "@/lib/airports/v2/normalize";
import { arrabury, sydney } from "@/test/fixtures";

jest.mock("next/link", () => jest.requireActual("@/test/mockNextLink"));

const sydneyRow = summarize(sydney);

function renderRow(props: Partial<Parameters<typeof AirportListItem>[0]> = {}) {
  const onSelect = jest.fn();
  const onPrefetch = jest.fn();
  const view = render(
    <ul>
      <AirportListItem
        airport={sydneyRow}
        selected={false}
        onSelect={onSelect}
        onPrefetch={onPrefetch}
        {...props}
      />
    </ul>,
  );
  return { ...view, onSelect, onPrefetch, link: screen.getByRole("link") };
}

describe("AirportListItem", () => {
  afterEach(() => jest.useRealTimers());

  it("shows the code, name, city and country, linking to the detail page", () => {
    const { link } = renderRow();
    expect(link).toHaveAttribute("href", "/airports/SYD");
    expect(link).toHaveTextContent("SYD");
    expect(link).toHaveTextContent("Sydney (Kingsford Smith)");
    expect(link).toHaveTextContent("Sydney, Australia");
    expect(link).not.toHaveAttribute("aria-current");
  });

  it("leaves out the city when it is the airport's own name", () => {
    const { link } = renderRow({ airport: summarize(arrabury) });
    expect(link).toHaveTextContent(/^AABArraburyAustralia$/);
  });

  it("marks the selected row and reports taps", async () => {
    const user = userEvent.setup();
    const { link, onSelect } = renderRow({ selected: true, enterDelayMs: 50 });
    expect(link).toHaveAttribute("aria-current", "true");
    expect(link.closest("li")).toHaveStyle({ animationDelay: "50ms" });
    await user.click(link);
    expect(onSelect).toHaveBeenCalledWith(sydneyRow);
  });

  it("prefetches after a short mouse hover, but not when the pointer passes over", async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const { link, onPrefetch } = renderRow();
    await user.hover(link);
    await user.unhover(link);
    act(() => jest.advanceTimersByTime(HOVER_INTENT_MS));
    expect(onPrefetch).not.toHaveBeenCalled();

    await user.hover(link);
    act(() => jest.advanceTimersByTime(HOVER_INTENT_MS));
    expect(onPrefetch).toHaveBeenCalledWith("SYD");
  });

  it("prefetches as soon as a finger touches the row, without waiting for a hover", async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const { link, onPrefetch } = renderRow();
    await user.pointer({ keys: "[TouchA>]", target: link });
    expect(onPrefetch).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(HOVER_INTENT_MS));
    expect(onPrefetch).toHaveBeenCalledTimes(1); // the touch "hover" didn't add another
  });

  it("prefetches on keyboard focus", () => {
    const { link, onPrefetch } = renderRow();
    fireEvent.focus(link);
    expect(onPrefetch).toHaveBeenCalledWith("SYD");
  });

  it("cancels a pending hover prefetch when it unmounts", async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const { link, onPrefetch, unmount } = renderRow();
    await user.hover(link);
    unmount();
    act(() => jest.advanceTimersByTime(HOVER_INTENT_MS));
    expect(onPrefetch).not.toHaveBeenCalled();
  });

  it("works without a prefetch handler", () => {
    const { link } = renderRow({ onPrefetch: undefined });
    expect(() => fireEvent.focus(link)).not.toThrow();
  });
});
