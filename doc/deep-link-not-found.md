# "Airport not found" shown too early on deep links

**Status:** fixed in `src/components/AirportDetailScreen.tsx` (branch
`fix/deep-link-show-airport-not-found`).

## Summary

Opening an airport page directly (a deep link such as `/airports/LHR`) could briefly, or
permanently on a slow connection, say **"Airport not found"** for an airport that exists. The
detail screen judged the code against the **cached** airport list, which appears instantly,
without waiting for the **fresh** list that was still loading. It now waits until no refresh is
in flight before deciding an airport doesn't exist.

## The problem

### How the data loads

`AirportsProvider` uses stale-while-revalidate:

1. On start-up, the list saved in Cache Storage from the last visit appears straight away
   (`dataSource: "cache"`, `status: "success"`).
2. A fresh list is requested at the same time (`isFetching: true`) and replaces the cached one
   when it arrives.

### What went wrong

`AirportDetailScreen` showed its loading screen only while `status === "loading"`, which is
when **nothing** is on screen. As soon as the cached list appeared, the status became
`"success"`, and the screen looked the code up in that list:

```tsx
// Before
if (status === "loading") return <LoadingScreen … />;
if (status === "error" && error) return <ErrorState … />;
if (!airport) return <NotFound />; // ← decided against the cached list
return <AirportDetail airport={airport} … />;
```

If the code wasn't in the cached list, the user saw "Airport not found" while the fresh list
was still on its way.

### When it happens

All three conditions are needed:

- **A deep link:** a shared link, bookmark, browser history entry or page refresh on
  `/airports/{code}`. Tapping a row in the list can't trigger it, because the row comes from the
  list already on screen.
- **A cached list from an earlier visit.** First-time visitors have no cache, so they see the
  normal loading screen.
- **The code is missing from that cached list.** For example, an airport added to the Qantas data
  since the user's last visit (the live API currently has one more airport than the committed
  mock snapshot), or a cache saved by an older version of the app.

### Impact

- **A wrong message for a valid link.** "We couldn't find an airport with the code 'XYZ'" tells
  the user the link is bad, so they may give up or ask for a new link.
- **On a fast connection it flickers:** not-found, then the airport a moment later. On a slow
  connection (a 3G phone, or the 20-second timeout) the wrong message stays up for the whole
  refresh.

## The fix

One extra check, placed before the not-found state:

```tsx
const { status, airports, error, reload, selectedCode, selectAirport, isFetching } =
  useAirports();
…
if (status === "loading") return <LoadingScreen label="Loading airport…" skeletonRows={0} />;
if (status === "error" && error) return <ErrorState … />;

// A deep link to an airport missing from the cached list may still be in the
// fresh list being fetched: keep loading until the refresh settles, and only
// then conclude the airport doesn't exist.
if (!airport && isFetching) {
  return <LoadingScreen label="Loading airport…" skeletonRows={0} />;
}

if (!airport) return <NotFound />;
```

### Resulting behaviour

| Cached list has the code? | Refresh state         | Shown                                                                           |
| ------------------------- | --------------------- | ------------------------------------------------------------------------------- |
| Yes                       | any                   | The airport straight away (unchanged)                                           |
| No                        | in flight             | **"Loading airport…"** (was: not found)                                         |
| No                        | succeeded, has it     | The airport                                                                     |
| No                        | succeeded, without it | "Airport not found" (correct)                                                   |
| No                        | failed                | "Airport not found", plus the connectivity banner explaining the refresh failed |
| No cache                  | in flight             | "Loading airport…" (unchanged)                                                  |

### Design choices

- **Use `isFetching`, not `dataSource`.** "Is a request still running?" is the real question:
  `isFetching` is true during the start-up refresh and during any manual **Retry**, so a retry from
  the not-found screen also shows loading instead of a stale verdict.
- **Airports in the cache are still shown at once.** The extra check only applies when the
  airport is _missing_, so the common case keeps its instant render.
- **Reuse the existing loading screen,** with the same label as the initial load, so the user
  sees one continuous "Loading airport…" rather than a new state.

### Known limitation

If the refresh **fails** (offline, upstream down) and the cached list lacks the code, the
screen shows "Airport not found", because no newer data is coming. The connectivity banner
above it says the refresh failed and how old the saved list is, and **Retry** reloads. A more
precise message ("This airport isn't in your saved list. Reconnect to check again.") would be a
small follow-up.

## Tests

`src/components/__tests__/AirportDetailScreen.test.tsx`, "deep link to an airport missing
from the cached list". Each test seeds the cache with only Sydney and controls the network
request:

| Test                                                                | Checks                                                         |
| ------------------------------------------------------------------- | -------------------------------------------------------------- |
| keeps loading while the refresh runs, then shows the airport        | `/airports/LHR`: "Loading airport…", no not-found; then London |
| shows not-found once the refresh confirms the code doesn't exist    | `/airports/XYZ`: loading, then "Airport not found"             |
| shows not-found when the refresh fails and the cache lacks the code | Offline failure → "Airport not found"                          |

The first two fail against the previous implementation. All 124 tests pass; lint, typecheck and
build are clean.

## Checking it by hand

1. Start the app with a slow mock API so the refresh takes a while:
   `npm run build && AIRPORTS_SOURCE=mock AIRPORTS_MOCK_DELAY_MS=5000 npm start`.
2. Open http://localhost:3000 and wait for the list, which saves it to the cache.
3. In the DevTools console, remove London from the cached copy:

   ```js
   const cache = await caches.open("airports-data-v1");
   const body = await (await cache.match("/__cache__/airports")).json();
   body.airports = body.airports.filter((a) => a.code !== "LHR");
   await cache.put("/__cache__/airports", new Response(JSON.stringify(body)));
   ```

4. Open http://localhost:3000/airports/LHR directly (type it in the address bar).
   - Before the fix: "Airport not found" for about 5 seconds, then London.
   - After the fix: "Loading airport…", then London.
