/**
 * useWindowedRows
 * Window-scroll list virtualisation for fixed-height rows. Returns the range of
 * row indexes that overlap the viewport (plus some overscan), so a list of
 * thousands of items only mounts the few dozen rows that can be seen.
 *
 * Rows must all be `rowHeightRem` tall; the list element is expected to be
 * `count * rowHeightRem` tall, with each row absolutely positioned at
 * `index * rowHeightRem`. Heights are in rem so they follow the user's font
 * size; they are converted to pixels with the root font size when measuring.
 *
 * When `scrollToIndex` is given, the window is scrolled to centre that row on
 * mount, before the first paint, so returning to a remembered row costs the
 * same as showing the top of the list.
 */
import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

export interface WindowedRange {
  /** First rendered index (inclusive). */
  start: number;
  /** Last rendered index (exclusive). */
  end: number;
}

export interface UseWindowedRowsOptions {
  count: number;
  rowHeightRem: number;
  listRef: RefObject<HTMLElement | null>;
  /** Extra rows rendered above and below the viewport. */
  overscan?: number;
  /** Row to centre in the viewport on mount (-1 or undefined for none). */
  scrollToIndex?: number;
}

function rootFontSizePx(): number {
  const size = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(size) && size > 0 ? size : 16;
}

/** Pure range calculation, exported for tests. */
export function computeRange(
  listTop: number,
  viewportHeight: number,
  rowHeightPx: number,
  count: number,
  overscan: number,
): WindowedRange {
  const first = Math.floor(-listTop / rowHeightPx);
  const last = Math.ceil((viewportHeight - listTop) / rowHeightPx);
  return {
    start: Math.min(count, Math.max(0, first - overscan)),
    end: Math.min(count, Math.max(0, last + overscan)),
  };
}

export function useWindowedRows({
  count,
  rowHeightRem,
  listRef,
  overscan = 8,
  scrollToIndex = -1,
}: UseWindowedRowsOptions): WindowedRange {
  // Server render and first client render: just the top of the list.
  const [range, setRange] = useState<WindowedRange>(() => ({
    start: 0,
    end: Math.min(count, 20),
  }));

  const update = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const next = computeRange(
      list.getBoundingClientRect().top,
      window.innerHeight,
      rowHeightRem * rootFontSizePx(),
      count,
      overscan,
    );
    setRange((current) =>
      current.start === next.start && current.end === next.end ? current : next,
    );
  }, [count, rowHeightRem, listRef, overscan]);

  // Restore the remembered row before the browser paints.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && scrollToIndex >= 0) {
      const rowPx = rowHeightRem * rootFontSizePx();
      const listTop = list.getBoundingClientRect().top + window.scrollY;
      const target = listTop + scrollToIndex * rowPx - (window.innerHeight - rowPx) / 2;
      window.scrollTo({ top: Math.max(0, target), behavior: "instant" });
    }
    update();
    // Only on mount: later changes are driven by scrolling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [update]);

  return range;
}
