# Server cache stampede on `/api/airports`

**Status:** fixed in `src/lib/airports/source.ts` (branch `fix/cache-stampede`).

## Summary

The server keeps the Qantas airport list in memory for an hour, but it cached only the
**finished result**, not the **request in progress**. While the first upstream fetch was running,
every other request also found the cache empty and started its own fetch. A burst of visitors
on a cold or expired cache turned into a burst of identical 3.9 MB downloads from the Qantas API.

The fix shares one in-flight fetch between all waiting requests, and serves the expired list if a
refresh fails.

## The problem

### Where

`getAirports()` in `src/lib/airports/source.ts` (live source only; the mock source reads a local
file and is unaffected):

```ts
// Before
if (memo && memo.expiresAt > Date.now()) return memo.airports; // 1. check
const airports = normalizeAirports(await loadLive()); //          2. slow fetch
memo = { airports, expiresAt: Date.now() + CACHE_TTL_MS }; //     3. store
return airports;
```

`memo` is written only after step 2 has finished. Between steps 1 and 3 there is no record that a
fetch is already running, so every request arriving in that window runs step 2 itself.

### Reproduction

A throwaway Jest test called `getAirports()` 10 times at once with a 200 ms mocked upstream:

| Scenario                                    | Upstream fetches |
| ------------------------------------------- | ---------------: |
| 10 concurrent requests, cold cache (before) |           **10** |
| 1 request, warm cache                       |                0 |
| 6 requests, upstream failing (before)       |                6 |

### When it happens

- **Cold instance.** After a deploy, scale-out or restart, the first burst of visitors all arrive
  before the first fetch completes.
- **Every hour.** When `CACHE_TTL_MS` (1 hour) passes, every request in the next fetch window
  refetches.
- **The window is wide.** Measured against the real API: 86–300 ms to first byte, then a 3.9 MB
  JSON body (about 359 KB gzipped), then parsing and normalising about 7,200 records. If the upstream
  is slow, the window stretches up to the 15 s timeout, which is exactly when a stampede does
  the most damage.

### Consequences

1. **N× load on the Qantas API.** Each concurrent request downloads the full payload. The upstream
   sits behind Akamai Bot Manager, so a burst from one server address risks being throttled or
   blocked, and then every request fails with a 502.
2. **Memory and CPU spikes.** Each request holds its own raw and normalised copy of the list and
   does its own parse. On a small serverless instance, tens of multi-MB copies can exhaust memory.
3. **Slower responses for the whole burst,** because the fetches compete for bandwidth and CPU.
4. **Redundant cache writes.** Each fetch overwrote `memo` when it finished (harmless, but
   wasted).

### Related weaknesses in the same code

- **Failures were not shared.** With the upstream down, every request made its own fetch: an
  outage was hit at full request rate.
- **No fallback to the expired list.** After an hour, the cached list was discarded the moment a
  refresh was needed. If that refresh failed, users got a 502 even though a usable list had been
  in memory a moment earlier.

## The fix

```ts
let memo: { airports: Airport[]; expiresAt: number } | null = null;
let inflight: Promise<Airport[]> | null = null; // the fetch currently running, if any

function refreshLive(): Promise<Airport[]> {
  inflight ??= loadLive()
    .then((raw) => {
      const airports = normalizeAirports(raw);
      memo = { airports, expiresAt: Date.now() + CACHE_TTL_MS };
      return airports;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

// in getAirports(), live source:
if (memo && memo.expiresAt > Date.now()) return memo.airports;
const stale = memo;
try {
  return await refreshLive();
} catch (error) {
  if (stale) {
    console.warn("[airports] refresh failed; serving the expired list", error);
    return stale.airports;
  }
  throw error;
}
```

### What each part does

| Part                                 | Effect                                                                                                                                                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inflight ??= …`                     | **Single-flight.** The first request on an empty or expired cache starts the fetch and stores its promise; every request that arrives while it runs awaits the same promise. One fetch per instance, however many visitors.                                             |
| Normalise and memoise inside `.then` | The 7,200-record conversion runs once, and all waiters receive **the same array**, not copies.                                                                                                                                                                          |
| `.finally(() => inflight = null)`    | The promise is forgotten once it settles. A **failure is not cached**: the requests waiting on it share the one failure, and the next request starts a fresh attempt.                                                                                                   |
| `stale` fallback                     | When a refresh of an expired list fails, the expired list is served (and the failure logged). Airport reference data changes rarely, so an hour-old list is far better than a 502. With no list at all, the error still propagates and the route returns 502 as before. |
| `resetAirportsMemo()`                | Now also clears `inflight`, so tests start from a clean state.                                                                                                                                                                                                          |

### Design choices

- **The refresh is awaited, not run in the background.** A classic stale-while-revalidate would
  return the expired list straight away and refresh in the background. On serverless platforms
  work after the response may be frozen or dropped unless it is registered (for example with
  Next.js's `after()`). Awaiting the shared refresh keeps the behaviour predictable: at most one
  request per instance per hour pays the refresh latency, and everyone waiting shares it.
- **No maximum age for the fallback.** While the upstream is down, the last good list is served
  indefinitely. The client already shows how old its data is, and for an airport list stale
  data is the right trade-off. Add a cap if this changes.
- **Failures are retried on the next request.** With single-flight, an outage now costs at most
  one concurrent upstream call per instance, instead of one per visitor.

## Tests

`src/lib/airports/__tests__/source.test.ts`, under "concurrency and expiry". Each test uses a
fetch mock that settles only when the test says so, so the in-flight window is held open:

| Test                                                             | Checks                                             |
| ---------------------------------------------------------------- | -------------------------------------------------- |
| shares one upstream fetch between concurrent cold requests       | 10 requests → 1 fetch; all receive the same array  |
| shares a failure between concurrent requests, then retries       | 5 requests → 1 fetch, all reject; next → 2nd fetch |
| refreshes an expired list with one fetch for concurrent requests | After the hour, 5 requests → 1 refresh fetch       |
| serves the expired list when its refresh fails                   | Upstream 503 after expiry → old list + warning     |
| resetAirportsMemo() also forgets an in-flight fetch              | Test isolation                                     |

The first four fail against the previous implementation.

## Limits and further work

- **Per instance only.** Each server instance (or serverless function instance) has its own
  memory, so each still makes one fetch when cold. Sharing across instances needs a shared
  cache (for example Redis or the platform's data cache) or CDN caching of `/api/airports`. The
  route already sends `Cache-Control: public, max-age=300, stale-while-revalidate=3600`, which
  lets a CDN absorb most traffic where one is in front.
- **No retry back-off.** During an outage with no list in memory, each request after a failure
  starts a new attempt (one at a time). A short cool-down after a failure would reduce load on a
  struggling upstream further.
- **No timeout on waiters beyond the fetch's own.** Waiters inherit the upstream fetch's 15 s
  timeout (`UPSTREAM_TIMEOUT_MS`), which is the right bound here.
