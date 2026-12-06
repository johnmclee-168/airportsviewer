import { anySignal, timeoutSignal } from "../abort";

type Statics = { any?: typeof AbortSignal.any; timeout?: typeof AbortSignal.timeout };
const statics = AbortSignal as unknown as Statics;
const original: Statics = { any: statics.any, timeout: statics.timeout };

/** Simulate an older browser (e.g. iOS 15) that lacks AbortSignal.any/timeout. */
function withoutNativeHelpers() {
  statics.any = undefined;
  statics.timeout = undefined;
}

afterEach(() => {
  statics.any = original.any;
  statics.timeout = original.timeout;
  jest.useRealTimers();
});

describe("timeoutSignal", () => {
  it("uses AbortSignal.timeout when available", () => {
    const native = new AbortController().signal;
    statics.timeout = jest.fn(() => native);
    const { signal, dispose } = timeoutSignal(1000);
    expect(signal).toBe(native);
    expect(statics.timeout).toHaveBeenCalledWith(1000);
    expect(() => dispose()).not.toThrow();
  });

  it("falls back to a timer that aborts with a TimeoutError", () => {
    withoutNativeHelpers();
    jest.useFakeTimers();
    const { signal } = timeoutSignal(1000);
    jest.advanceTimersByTime(999);
    expect(signal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect((signal.reason as DOMException).name).toBe("TimeoutError");
  });

  it("dispose() cancels the fallback timer", () => {
    withoutNativeHelpers();
    jest.useFakeTimers();
    const { signal, dispose } = timeoutSignal(1000);
    dispose();
    jest.advanceTimersByTime(5000);
    expect(signal.aborted).toBe(false);
  });
});

describe("anySignal", () => {
  it("uses AbortSignal.any when available", () => {
    const native = new AbortController().signal;
    statics.any = jest.fn(() => native);
    const inputs = [new AbortController().signal];
    const { signal, dispose } = anySignal(inputs);
    expect(signal).toBe(native);
    expect(statics.any).toHaveBeenCalledWith(inputs);
    expect(() => dispose()).not.toThrow();
  });

  describe("fallback", () => {
    beforeEach(withoutNativeHelpers);

    it("aborts when any input aborts, with that input's reason", () => {
      const a = new AbortController();
      const b = new AbortController();
      const { signal } = anySignal([a.signal, b.signal]);
      expect(signal.aborted).toBe(false);
      b.abort("second");
      expect(signal.aborted).toBe(true);
      expect(signal.reason).toBe("second");
      a.abort("first"); // Later aborts don't change the reason.
      expect(signal.reason).toBe("second");
    });

    it("is aborted immediately if an input already is", () => {
      const a = new AbortController();
      a.abort("early");
      const { signal, dispose } = anySignal([new AbortController().signal, a.signal]);
      expect(signal.aborted).toBe(true);
      expect(signal.reason).toBe("early");
      expect(() => dispose()).not.toThrow();
    });

    it("dispose() detaches from the inputs", () => {
      const a = new AbortController();
      const remove = jest.spyOn(a.signal, "removeEventListener");
      const { signal, dispose } = anySignal([a.signal]);
      dispose();
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      a.abort();
      expect(signal.aborted).toBe(false);
    });

    it("detaches from every input after the first abort", () => {
      const a = new AbortController();
      const b = new AbortController();
      const removeB = jest.spyOn(b.signal, "removeEventListener");
      anySignal([a.signal, b.signal]);
      a.abort();
      expect(removeB).toHaveBeenCalledWith("abort", expect.any(Function));
    });
  });
});
