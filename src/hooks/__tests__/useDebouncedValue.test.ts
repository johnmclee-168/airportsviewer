import { act, renderHook } from "@testing-library/react";
import { useDebouncedValue } from "../useDebouncedValue";

describe("useDebouncedValue", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("starts with the initial value", () => {
    const { result } = renderHook(() => useDebouncedValue("a", 100));
    expect(result.current).toBe("a");
  });

  it("only takes the latest value once it has been stable for the delay", () => {
    const { result, rerender } = renderHook(({ value }) => useDebouncedValue(value, 100), {
      initialProps: { value: "s" },
    });
    rerender({ value: "sy" });
    act(() => jest.advanceTimersByTime(60));
    rerender({ value: "syd" });
    act(() => jest.advanceTimersByTime(60));
    expect(result.current).toBe("s");
    act(() => jest.advanceTimersByTime(40));
    expect(result.current).toBe("syd");
  });
});
