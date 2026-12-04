import { act, renderHook } from "@testing-library/react";
import { useNow } from "../useNow";

describe("useNow", () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date("2026-12-04T00:00:00Z") }));
  afterEach(() => jest.useRealTimers());

  it("returns the current time and refreshes it every 30 seconds by default", () => {
    const { result } = renderHook(() => useNow());
    expect(result.current.toISOString()).toBe("2026-12-04T00:00:00.000Z");
    act(() => jest.advanceTimersByTime(29_999));
    expect(result.current.toISOString()).toBe("2026-12-04T00:00:00.000Z");
    act(() => jest.advanceTimersByTime(1));
    expect(result.current.toISOString()).toBe("2026-12-04T00:00:30.000Z");
  });

  it("uses a custom interval and stops when unmounted", () => {
    const { result, unmount } = renderHook(() => useNow(1_000));
    act(() => jest.advanceTimersByTime(1_000));
    expect(result.current.toISOString()).toBe("2026-12-04T00:00:01.000Z");
    unmount();
    expect(jest.getTimerCount()).toBe(0);
  });
});
