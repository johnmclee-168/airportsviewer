/**
 * Abort-signal helpers that work on older browsers.
 *
 * `AbortSignal.any` needs Chrome 116 / Safari 17.4 and `AbortSignal.timeout`
 * needs Chrome 103 / Safari 16. Real customers still use iPhones on older iOS,
 * where calling either throws "undefined is not a function" and the airport list
 * never loads. Each helper uses the native API when it exists and otherwise
 * falls back to a plain AbortController (supported everywhere we run).
 *
 * Every helper returns `dispose()`, which removes the listeners or timer the
 * fallback created. Call it once the guarded work has finished, so a long-lived
 * caller signal doesn't keep collecting listeners. It is a no-op for the native
 * path.
 */

export interface DisposableSignal {
  signal: AbortSignal;
  dispose: () => void;
}

const noop = () => {};

/** A signal that aborts after `ms` milliseconds with a "TimeoutError" reason. */
export function timeoutSignal(ms: number): DisposableSignal {
  if (typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(ms), dispose: noop };
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
    ms,
  );
  return { signal: controller.signal, dispose: () => clearTimeout(timer) };
}

/** A signal that aborts as soon as any of `signals` aborts, with that signal's reason. */
export function anySignal(signals: AbortSignal[]): DisposableSignal {
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any(signals), dispose: noop };
  }

  // Fallback: one controller, aborted by whichever input fires first.
  const controller = new AbortController();
  const alreadyAborted = signals.find((s) => s.aborted);
  if (alreadyAborted) {
    controller.abort(alreadyAborted.reason);
    return { signal: controller.signal, dispose: noop };
  }

  const listeners = signals.map((source) => {
    const onAbort = () => {
      controller.abort(source.reason);
      dispose(); // The first abort wins; the other listeners are no longer needed.
    };
    source.addEventListener("abort", onAbort, { once: true });
    return { source, onAbort };
  });
  function dispose() {
    for (const { source, onAbort } of listeners) source.removeEventListener("abort", onAbort);
  }
  return { signal: controller.signal, dispose };
}
