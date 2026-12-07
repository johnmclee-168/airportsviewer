import { computeRange } from "../useWindowedRows";

describe("computeRange", () => {
  // 64px rows, 640px viewport (10 rows), 2 rows of overscan.
  const range = (listTop: number, count = 100) => computeRange(listTop, 640, 64, count, 2);

  it("covers the viewport plus overscan at the top of the list", () => {
    expect(range(0)).toEqual({ start: 0, end: 12 });
  });

  it("accounts for content above the list", () => {
    // List starts 320px down the viewport: only 5 rows fit.
    expect(range(320)).toEqual({ start: 0, end: 7 });
  });

  it("follows the scroll position", () => {
    // Scrolled 50 rows into the list.
    expect(range(-50 * 64)).toEqual({ start: 48, end: 62 });
    // Part-way through a row.
    expect(range(-50 * 64 - 30)).toEqual({ start: 48, end: 63 });
  });

  it("clamps to the list bounds", () => {
    expect(range(-95 * 64)).toEqual({ start: 93, end: 100 });
    expect(range(-500 * 64)).toEqual({ start: 100, end: 100 });
    expect(range(5000)).toEqual({ start: 0, end: 0 });
    expect(range(0, 3)).toEqual({ start: 0, end: 3 });
  });
});
