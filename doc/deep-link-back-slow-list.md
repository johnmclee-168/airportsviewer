# Slow list after returning from a deep-linked airport

**Branch:** `fix/deep-link-back-slow-list`

## Symptom

1. Open an airport detail page directly, for example `/airports/SYD`.
2. Press **All airports** (or **Back to airports**).

The list takes seconds to appear and the page stays frozen after it does. The delay depends on
which airport was opened: Adelaide is instant, while Sydney and Zurich freeze a phone-class CPU
for tens of seconds.

## Cause

The list remembers the selected airport and, when it mounts, renders **every row from the top
of the list down to that airport** so it can scroll the airport into view.

1. **A deep link selects the airport.** `AirportDetailScreen` calls `selectAirport(code)` so the
   list highlights it, even though the user never scrolled the list to it.
2. **Back mounts a new list.** With no list in the history, `goBack` calls `router.push("/")`,
   and `AirportList` mounts from scratch.
3. **The first page grows to reach the selection.** In `AirportResults` (old code):

   ```ts
   const [limit, setLimit] = useState(() => {
     const selectedIndex = selectedCode ? results.findIndex((a) => a.code === selectedCode) : -1;
     return Math.max(PAGE_SIZE, selectedIndex + PAGE_SIZE / 2);
   });
   ```

   The list is sorted by name, so Sydney (Kingsford Smith) is at index 6,219. The first render is
   6,244 rows, not 50. Each row is a Next `<Link>` with about 8 elements and its own
   `animate-fade-in-up` CSS animation, about 50,000 DOM elements in a single React commit.

4. **Scrolling to it forces layout of everything.** `scrollIntoView` on the selected row lays
   out the whole list. Thousands of entrance animations then start at the same moment.

Paging (`PAGE_SIZE` plus an IntersectionObserver "Show more" sentinel) spreads the cost only when
the user scrolls down gradually. Restoring the selection skipped it and did all the work at once.

The same expansion happened on browser Back from a detail page opened from the list. The list
page mounts again and recomputes `limit`, but that case was usually milder: the user can only
select a row they have already scrolled to.

## Fix: virtualise the list

Only the rows that overlap the viewport, plus a few above and below, are mounted. The cost of
showing the list no longer depends on its length or on where the selected airport sits.

### `src/hooks/useWindowedRows.ts` (new)

A small window-scroll virtualiser for fixed-height rows. No dependency was added.

- `computeRange(listTop, viewportHeight, rowHeightPx, count, overscan)` is a pure function. It
  works out which row indexes overlap the viewport from the list's `getBoundingClientRect().top`,
  then adds 8 rows of overscan above and below.
- The hook recomputes the range on `scroll` (passive) and `resize`. It updates state only when
  the range actually changes.
- **Restoring a row:** given `scrollToIndex`, it scrolls the window so that row is centred, in a
  layout effect. That runs before the first paint, so the list never flashes at the top and then
  jumps.
- Row height is in rem (`4rem`) and converted with the root font size. Rows stay correct if the
  user changes their browser font size.

### `src/components/AirportListItem.tsx`

- Every row is exactly `ROW_HEIGHT_REM` (4rem) tall and absolutely positioned at
  `index × 4rem`. The `<ul>` is `count × 4rem` tall, so the page scrollbar still reflects the
  whole list.
- Row dividers moved from the list's `divide-y` to a `border-t` on every row but the first. With
  absolute positioning, `:first-child` no longer means "row 0".
- `aria-setsize` and `aria-posinset` tell screen readers the true position ("row 6,220 of
  7,189") even though only a few rows exist in the DOM.
- The entrance animation is now opt-in (`animateIn`).

### `src/components/AirportList.tsx`

- `AirportResults` renders `results.slice(start, end)` from `useWindowedRows` and passes the
  selected airport's index as `scrollToIndex`.
- Removed: `PAGE_SIZE`, the "Show more (N remaining)" button, the IntersectionObserver sentinel and
  the `scrollIntoView` effect.
- Rows cascade in only for the first `ENTRANCE_MS` (700 ms) after the list appears. Rows that
  scroll into view later appear without animating.

### `src/components/AirportDetailScreen.tsx`

`goBack` on a deep link now calls `router.push("/", { scroll: false })`.

This was found while measuring the fix. After a push, Next's layout router scrolls the new page to
the top (`htmlElement.scrollTop = 0` in `layout-router.js`). That happens in its own
mount/update lifecycle, which runs **after** the list's layout effect, so it undid the restored
position.

The old code avoided it by accident: its `scrollIntoView` ran in a passive `useEffect`, after
Next's reset. Opting out for this one navigation lets the list own its scroll position. The
"Airport not found" and error-screen buttons still use the default, because there is no row to
restore.

## Measurements

Headless Chrome against a production build (`next start`, `AIRPORTS_SOURCE=mock`, 7,189 airports),
400 × 850 window:

- Open `/airports/<code>`, wait for the detail page, then click **All airports**.
- "List painted" is the time from the click until two animation frames after the first list row
  appears.
- "Longest freeze" is the longest
  [long task](https://developer.mozilla.org/docs/Web/API/PerformanceLongTaskTiming) in the next
  1.5 s.
- 4× CPU uses `Emulation.setCPUThrottlingRate`, roughly a mid-range phone.

### Before (main)

| Deep link | Index in list | Rows mounted | DOM elements | List painted | Longest freeze | List painted (4× CPU) | Longest freeze (4× CPU) |
| --------- | ------------: | -----------: | -----------: | -----------: | -------------: | --------------------: | ----------------------: |
| ADL       |            35 |           60 |          537 |        54 ms |              — |                 59 ms |                       — |
| LHR       |         3,594 |        3,619 |       29,009 |       567 ms |          1.2 s |                 4.0 s |                   3.1 s |
| SYD       |         6,219 |        6,244 |       50,009 |        2.0 s |          5.4 s |                  16 s |                    56 s |
| ZRH       |         7,185 |  7,189 (all) |       57,567 |        3.3 s |          9.6 s |                  31 s |                    30 s |

### After (this branch)

| Deep link | Rows mounted | DOM elements | List painted | Longest freeze | List painted (4× CPU) | Longest freeze (4× CPU) | Selected row on screen |
| --------- | -----------: | -----------: | -----------: | -------------: | --------------------: | ----------------------: | :--------------------: |
| ADL       |           29 |          287 |        57 ms |              — |                 55 ms |                       — |           ✓            |
| LHR       |           29 |          287 |        38 ms |              — |                 64 ms |                       — |           ✓            |
| SYD       |           29 |          287 |        37 ms |              — |                 64 ms |                       — |           ✓            |
| ZRH       |           20 |          215 |        38 ms |              — |                 45 ms |                       — |           ✓            |

"—" means no long task (none over 50 ms). ZRH is near the end of the list, so there are fewer
rows below it to overscan.

The time to show the list is now constant. At 4× CPU it went from **16 s to 64 ms** for Sydney,
and from 31 s to 45 ms for Zurich, and the long freeze afterwards is gone. The DOM shrank about
200-fold.

### Other paths

| Path (after the fix)                                                         | Result                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| List → scroll to SYD → tap it → **All airports** (`router.back()`)           | 29 rows mounted, SYD centred and highlighted                                    |
| Scroll the whole list top to bottom, 1,000 px per frame, 4× CPU (460 frames) | median frame 17 ms, 95th percentile 18 ms, worst 20 ms; at most 29 rows mounted |

Before the fix, scrolling to the bottom left all 7,189 rows (about 57,000 elements) in the DOM.
It now stays under 30 rows wherever the user is.

## Tests

- `src/hooks/__tests__/useWindowedRows.test.ts`: `computeRange` at the top, with content above the
  list, mid-scroll, part-way through a row, and clamped at both ends.
- `src/components/__tests__/AirportList.test.tsx`, which replaces "renders long lists in pages":
  - With 5,000 airports, fewer than 30 rows are mounted, the `<ul>` is the full height, and
    `aria-setsize` is 5,000.
  - After a scroll event with the list 64,000 px above the viewport, row 1,000 is mounted and
    row 0 is not.
  - **Regression:** mounting the list with airport 4,500 selected (as after a deep link) centres
    it with `window.scrollTo` and mounts fewer than 40 rows. The old code mounted 4,525.
- `src/components/__tests__/AirportDetailScreen.test.tsx`: Back from a deep link pushes
  `"/"` with `{ scroll: false }`.

The three new `AirportList` tests fail against the old list components.

## Trade-offs

- **Fixed row height.** Names and places are `truncate`d to one line, so every row is the same
  height. A future row design with wrapping text would need measured heights; a library such as
  `@tanstack/react-virtual` handles that.
- **Browser find-in-page** (Ctrl/⌘+F) only sees mounted rows. The search box filters the full
  list and is the intended way to find an airport.
- **jsdom has no layout.** Unit tests rely on `computeRange` and on mocked `getBoundingClientRect`
  and `window.scrollTo`. The real scroll behaviour was checked in Chrome as described above.

## Reproducing the measurement

The measurement script is not part of the repo. It starts `next start` on port 3414 and headless
Chrome on debug port 9344, then drives the page over the Chrome DevTools Protocol.

1. `npm run build`
2. Run the script with `node <script> <path-to-airportsviewer>`.

Its steps are listed in [Measurements](#measurements).
