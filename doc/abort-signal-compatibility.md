# Abort signals on older browsers

**Status:** fixed in `src/lib/abort.ts` and `src/lib/airports/client.ts` (branch
`fix/abort-signal-compatibility`).

## Summary

The browser-side fetcher combined the caller's abort signal with a 20-second timeout using
`AbortSignal.any` and `AbortSignal.timeout`. Both are recent additions to the platform. On
browsers without them, `fetchAirports()` threw `TypeError: AbortSignal.any is not a function`
before making the request, so **the airport list never loaded**. The fix feature-detects both
APIs and falls back to a plain `AbortController`, which every supported browser has.

## The problem

### Where

`fetchAirports()` in `src/lib/airports/client.ts`:

```ts
// Before
const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
```

`AirportsProvider` always passes a signal (so it can cancel the request on unmount or retry), so
the `AbortSignal.any` branch runs on every load.

### Browser support

| API                   | Chrome | Safari / iOS | Firefox |
| --------------------- | -----: | -----------: | ------: |
| `AbortController`     |     66 |         12.1 |      57 |
| `AbortSignal.timeout` |    103 |           16 |     100 |
| `AbortSignal.any`     |    116 |         17.4 |     124 |

Safari's version follows iOS, and every browser on iOS (including Chrome for iOS) uses
Safari's engine. So any iPhone not updated to **iOS 17.4** (March 2024) was affected:

- **iOS 16.0 – 17.3:** `AbortSignal.any` is missing, so the list fails to load.
- **iOS 15 and earlier:** `AbortSignal.timeout` is missing too and fails first, one line earlier.
  Fixing `any` alone would not have helped these devices.

### Impact

The challenge brief only requires Chrome, where both APIs exist, so this didn't show up in
development or in the headless-Chrome tests. Real Qantas customers do use older iPhones: devices
that can't upgrade past iOS 15 or 16, and people who postpone updates. For them the app showed
the error screen ("Something went wrong") on every visit, with no workaround. The failure
happened before any network request, so **Retry** failed the same way, and the offline cache
stayed empty because it is only filled after a successful load.

## The fix

### Helpers: `src/lib/abort.ts`

Two small functions use the native API when it exists, and otherwise build the same behaviour
from an `AbortController`:

```ts
export interface DisposableSignal {
  signal: AbortSignal;
  dispose: () => void;
}

timeoutSignal(ms): DisposableSignal; // aborts after `ms` with a "TimeoutError" DOMException
anySignal(signals): DisposableSignal; // aborts when any input aborts, with that input's reason
```

| Helper          | Native path                | Fallback                                                                                                                                                                                                                                      |
| --------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeoutSignal` | `AbortSignal.timeout(ms)`  | `AbortController` + `setTimeout` that aborts with `new DOMException(…, "TimeoutError")`, matching the native reason.                                                                                                                          |
| `anySignal`     | `AbortSignal.any(signals)` | One `AbortController`. If an input is already aborted, abort at once with its reason. Otherwise listen for `abort` on each input (`once: true`); the first one to fire aborts the controller with its reason and removes the other listeners. |

**Feature detection, not browser sniffing.** Each helper checks
`typeof AbortSignal.any === "function"` (or `.timeout`). Modern browsers keep the native
implementation; only browsers that lack it take the fallback.

**`dispose()`.** The fallback adds a timer and event listeners. If they were never removed, a
long-lived caller signal (the provider's) would collect a listener per request, and the
timer would keep a reference alive for 20 seconds after a fast response. `dispose()` removes both.
It is a no-op on the native path.

### Using them: `fetchAirports()`

```ts
const timeout = timeoutSignal(REQUEST_TIMEOUT_MS);
const combined = signal ? anySignal([signal, timeout.signal]) : timeout;

try {
  // fetch with combined.signal, then read and validate the body (unchanged)
  // timeout.signal.aborted still distinguishes a timeout from a caller abort
} finally {
  combined.dispose();
  timeout.dispose();
}
```

Cleanup happens in `finally`, after the **body** has been read, not just after `fetch()`
resolves. The timeout must still be able to abort a slow download of the ~2.6 MB response.

Error handling is unchanged: a caller abort is rethrown as-is, a timeout becomes
`AirportsError("timeout")`, and other failures become `"offline"` or `"network"`.

### What was considered

- **A polyfill package.** It would patch globals for the whole app. Two 20-line functions with
  tests are smaller and keep the scope explicit.
- **Dropping the timeout or the caller signal on old browsers.** That would lose cancellation
  (stale responses overwriting newer ones) or the 20-second limit (an endless spinner on a
  stalled connection). The fallback keeps both.
- **Always using the fallback.** That would work everywhere, but native signals are handled
  natively (timers that respect page suspension, no listener bookkeeping), so the fallback
  is kept for browsers that need it.

## Tests

**`src/lib/__tests__/abort.test.ts`** covers both helpers on both paths (100% coverage). Old
browsers are simulated by setting `AbortSignal.any` and `AbortSignal.timeout` to `undefined`:

| Test                                                      | Checks                                                 |
| --------------------------------------------------------- | ------------------------------------------------------ |
| uses AbortSignal.timeout / AbortSignal.any when available | The native API is called and its signal returned       |
| falls back to a timer that aborts with a TimeoutError     | Not aborted at 999 ms, aborted at 1000 ms, reason name |
| dispose() cancels the fallback timer                      | No abort after `dispose()`                             |
| aborts when any input aborts, with that input's reason    | First abort wins; later aborts don't change the reason |
| is aborted immediately if an input already is             | Pre-aborted input                                      |
| dispose() detaches from the inputs                        | Listener removed; later abort ignored                  |
| detaches from every input after the first abort           | No listeners left on the other inputs                  |

**`src/lib/airports/__tests__/client.test.ts`**, "on browsers without AbortSignal.any /
AbortSignal.timeout", runs `fetchAirports()` with both APIs removed:

| Test                                                     | Checks                                                 |
| -------------------------------------------------------- | ------------------------------------------------------ |
| still loads the airports when the caller passes a signal | The bug itself: the list loads                         |
| forwards a caller abort to the request                   | Cancelling the caller signal aborts the fetch          |
| reports a timeout from the fallback timer                | After 20 s (fake timers) the error kind is `"timeout"` |

All three fail against the previous implementation.

## Checking on a real device

Desktop Chrome can't reproduce the bug, because it has both APIs. To check:

- an iPhone or the iOS Simulator (Xcode) on iOS 16.x or 17.0–17.3, opening the app over the
  local network or a preview deployment; or
- a cloud device service (BrowserStack, Sauce Labs) with Safari 15/16.

Before the fix, the error screen appears and the console shows `TypeError: AbortSignal.any is
not a function` (or `.timeout` on iOS 15). After the fix, the list loads.

## Related

The server side (`src/lib/airports/source.ts`) also uses `AbortSignal.timeout` for the upstream
request. That runs in Node.js (the app requires 20.9+, which has it), not in the browser, so it is unaffected and was not
changed.
