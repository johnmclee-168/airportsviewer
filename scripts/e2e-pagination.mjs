#!/usr/bin/env node
/**
 * End-to-end check of the paginated airport list against the production build,
 * in headless Google Chrome (driven over CDP, see scripts/e2e/cdp.mjs).
 *
 * Starts the Express mock API (v2 endpoints) and `next start` proxying to it,
 * then checks, from the browser's point of view:
 *  1. first paint: only page 1 (50 airports, a few KB) is downloaded, once
 *     (the layout's preload is reused), the v1 full list is never requested,
 *     and page 2 is read ahead before any scrolling;
 *  2. infinite scroll: scrolling appends pages 2, 3, 4 in API order, each
 *     requested exactly once, with no duplicate rows, and new rows appear fast
 *     because they were read ahead;
 *  3. server-side search and filters page the same way (search page 2 on
 *     scroll, type filter totals);
 *  4. detail: tapping a row loads it from the detail API, and Back restores the
 *     list with every loaded page and no re-download;
 *  5. the end of the list: on the 578-airport alt dataset, scrolling reaches
 *     "That's all 578 airports" after exactly 12 page requests;
 *  6. no errors in the browser console throughout, in particular no React
 *     hydration mismatch (the server renders the loading state, while the first
 *     page may already be back by the time the list hydrates).
 *
 * Usage: npm run build && npm run test:e2e-pagination
 * Env:   CHROME_PATH (Chrome binary), E2E_VERBOSE=1 (show server output).
 */
import {
  connectToPage,
  createChecks,
  launchChrome,
  recordNetwork,
  recordPageErrors,
  sleep,
  startProcess,
  waitForHttp,
} from "./e2e/cdp.mjs";

const APP_PORT = 3410;
const MOCK_PORT = 4310;
const DEBUG_PORT = 9340;
const APP = `http://localhost:${APP_PORT}`;
const MOCK = `http://localhost:${MOCK_PORT}`;
const PAGE_SIZE = 50;

const { check, failures } = createChecks();

const mock = startProcess(
  "node",
  ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/mock-api-server.mjs"],
  { MOCK_API_PORT: String(MOCK_PORT), MOCK_API_DATASET: "full", MOCK_API_DELAY_MS: "0" },
);
const app = startProcess("npx", ["next", "start", "-p", String(APP_PORT)], {
  AIRPORTS_UPSTREAM_URL: `${MOCK}/flight/refData/airport`,
  AIRPORTS_V2_UPSTREAM_URL: `${MOCK}/v2/flight/refData/airport`,
});
const chrome = launchChrome({ debugPort: DEBUG_PORT });

/** Page numbers requested from `prefix`, in request order. */
const pagesRequested = (network, prefix) =>
  network.matching(prefix).map((r) => Number(new URL(r.url).searchParams.get("page")));
const unique = (values) => new Set(values).size === values.length;

let page;
try {
  await waitForHttp(`${MOCK}/health`);
  await waitForHttp(APP);
  page = await connectToPage(DEBUG_PORT);
  const network = recordNetwork(page);
  const pageErrors = recordPageErrors(page);
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Network.enable");

  const rowCount = () =>
    page.evaluate(`document.querySelectorAll('[aria-label="Airports"] a').length`);
  const rowCodes = () =>
    page.evaluate(
      `[...document.querySelectorAll('[aria-label="Airports"] a')].map(a => a.dataset.code)`,
    );
  const headerCount = () =>
    page.evaluate(`document.querySelector("#airports-heading + p")?.innerText ?? ""`);
  const scrollToEnd = () => page.evaluate(`window.scrollTo(0, document.body.scrollHeight)`);
  const waitForRows = (n, ms) =>
    page.waitFor(`document.querySelectorAll('[aria-label="Airports"] a').length >= ${n}`, ms);
  /** Scrolls to the end and returns how long it took for `n` rows to be on screen. */
  const scrollUntilRows = async (n) => {
    const started = Date.now();
    await scrollToEnd();
    const ok = await waitForRows(n, 10_000);
    return ok ? Date.now() - started : null;
  };
  /** Types one character at a time, faster than the 250ms search debounce. */
  const typeInSearch = async (text) => {
    await page.evaluate(`document.querySelector("#airport-search").focus()`);
    for (const character of text) {
      await page.send("Input.insertText", { text: character });
      await sleep(60);
    }
  };
  const apiPage = (path) => page.evaluate(`fetch(${JSON.stringify(path)}).then(r => r.json())`);

  /** Hard-loads `url` and checks the page hydrates and runs without console errors. */
  const checkCleanLoad = async (label, url, ready) => {
    const before = pageErrors.length;
    await page.send("Page.navigate", { url });
    await page.waitFor(ready);
    await sleep(500);
    const errors = pageErrors.slice(before);
    check(`${label} loads with no console errors`, errors.length === 0, errors.join("\n    "));
  };

  // ---- 1. First paint (a cold, hard load)
  await page.send("Page.navigate", { url: APP });
  check("first page renders 50 rows", await waitForRows(PAGE_SIZE), `rows: ${await rowCount()}`);
  check(
    "header shows the full total",
    (await headerCount()) === "7,189 airports",
    await headerCount(),
  );
  await sleep(500);
  const first = network.matching("/api/v2/airports?page=1&");
  check(
    "page 1 is downloaded once (preload reused)",
    first.length === 1,
    `requests: ${first.map((r) => r.path).join(", ")}`,
  );
  const firstBytes = first[0]?.bytes ?? Infinity;
  check(`page 1 is small (${firstBytes} bytes on the wire)`, firstBytes < 20_000);
  check("the v1 full list is never requested", network.matching("/api/airports").length === 0);
  check(
    "page 2 is read ahead before scrolling",
    pagesRequested(network, "/api/v2/airports?").includes(2) && (await rowCount()) === PAGE_SIZE,
  );
  check(
    "the list hydrates with no console errors",
    pageErrors.length === 0,
    pageErrors.join("\n    "),
  );

  // ---- 2. Infinite scroll
  const timings = [];
  for (const target of [100, 150, 200]) timings.push(await scrollUntilRows(target));
  check(
    "scrolling appends pages until 200 rows",
    timings.every((t) => t !== null),
    `rows: ${await rowCount()}, timings: ${timings.join(", ")}`,
  );
  const listPages = pagesRequested(network, "/api/v2/airports?");
  check(
    "pages are requested in order, each once (plus one read ahead)",
    JSON.stringify(listPages) === JSON.stringify([1, 2, 3, 4, 5]),
    `pages: ${listPages.join(", ")}`,
  );
  const codes = await rowCodes();
  check("no airport appears twice", unique(codes), `${codes.length} rows`);
  const apiPage3 = await apiPage("/api/v2/airports?page=3&pageSize=50");
  check(
    "rows follow the API order",
    JSON.stringify(codes.slice(100, 150)) === JSON.stringify(apiPage3.airports.map((a) => a.code)),
  );
  const slowest = Math.max(...timings.filter((t) => t !== null));
  check(`read-ahead pages appear quickly (slowest ${slowest}ms)`, slowest < 1500);

  // ---- 3. Search and filters
  await page.evaluate(`window.scrollTo(0, 0)`);
  network.clear();
  await typeInSearch("san");
  const searchReady = await page.waitFor(
    `/ of 7,189$/.test(document.querySelector("#airports-heading + p")?.innerText ?? "")`,
  );
  const searchTotal = (await apiPage("/api/v2/airports/search?q=san&pageSize=1")).pagination
    .totalItems;
  check(
    `search shows its own total (${await headerCount()})`,
    searchReady && (await headerCount()) === `${searchTotal.toLocaleString("en-US")} of 7,189`,
  );
  check(
    "search is debounced into one request for the whole word",
    network.matching("/api/v2/airports/search?").filter((r) => r.path.includes("page=1&"))
      .length === 1,
    network
      .matching("/api/v2/airports/search?")
      .map((r) => r.path)
      .join(", "),
  );
  await scrollUntilRows(Math.min(searchTotal, 100));
  check(
    "scrolling a search loads its page 2",
    network.matching("/api/v2/airports/search?q=san&page=2&").length === 1 &&
      (await rowCount()) === Math.min(searchTotal, 100),
    `rows: ${await rowCount()}`,
  );

  await page.evaluate(`document.querySelector('[aria-label="Clear search"]').click()`);
  check("clearing the search restores the loaded list", await waitForRows(200, 5000));
  await page.evaluate(`window.scrollTo(0, 0)`);
  await page.evaluate(
    `[...document.querySelectorAll("label")].find(l => l.innerText === "International").click()`,
  );
  check(
    "the International filter searches the server",
    await page.waitFor(
      `document.querySelector("#airports-heading + p")?.innerText === "259 of 7,189"`,
    ),
    await headerCount(),
  );
  await page.evaluate(
    `[...document.querySelectorAll("label")].find(l => l.innerText === "All").click()`,
  );
  await waitForRows(200, 5000);

  // ---- 4. Detail and back
  network.clear();
  await page.evaluate(`window.scrollTo(0, 0)`);
  await page.evaluate(`document.querySelector('a[href="/airports/AAL"]').click()`);
  check(
    "tapping a row opens its detail",
    await page.waitFor(`document.querySelector("#airport-name")?.innerText === "Aalborg"`),
  );
  check(
    "the detail comes from the detail API",
    (await page.waitFor(`!!document.querySelector('[aria-label="Currency"]')`)) &&
      network.matching("/api/v2/airports/AAL").length === 1,
  );
  network.clear();
  await page.evaluate(
    `[...document.querySelectorAll("button")].find(b => b.innerText === "All airports").click()`,
  );
  check(
    "Back returns to the list with every loaded page",
    await waitForRows(200, 5000),
    `rows: ${await rowCount()}`,
  );
  check(
    "Back does not download the list again",
    network.matching("/api/v2/airports?").length === 0,
    network
      .matching("/api/v2/airports?")
      .map((r) => r.path)
      .join(", "),
  );

  // A deep link is a hard load too: the detail page must hydrate cleanly.
  await checkCleanLoad(
    "a detail deep link",
    `${APP}/airports/SYD`,
    `!!document.querySelector('[aria-label="Currency"]')`,
  );

  // ---- 5. End of the list (alt dataset: 578 airports = 12 pages)
  await fetch(`${MOCK}/__mock/settings?dataset=alt`, { method: "POST" });
  await page.send("Network.setCacheDisabled", { cacheDisabled: true });
  network.clear();
  await page.send("Page.navigate", { url: APP });
  await waitForRows(PAGE_SIZE);
  for (
    let i = 0;
    i < 20 && !(await page.evaluate(`!!document.querySelector('[data-testid="end-of-list"]')`));
    i++
  ) {
    await scrollToEnd();
    await sleep(150);
  }
  const endText = await page.evaluate(
    `document.querySelector('[data-testid="end-of-list"]')?.innerText ?? ""`,
  );
  check("scrolling reaches the end of the list", endText === "That’s all 578 airports.", endText);
  check(
    "every airport is shown exactly once",
    (await rowCount()) === 578 && unique(await rowCodes()),
  );
  const altPages = pagesRequested(network, "/api/v2/airports?");
  check(
    "exactly 12 pages were requested, no more",
    JSON.stringify(altPages) === JSON.stringify(Array.from({ length: 12 }, (_, i) => i + 1)),
    `pages: ${altPages.join(", ")}`,
  );
  check(
    "no load-more control is left at the end",
    !(await page.evaluate(`!!document.querySelector('[data-testid="load-more"]')`)),
  );

  // ---- 6. Nothing went wrong in the page along the way
  check(
    "no console errors during the whole run",
    pageErrors.length === 0,
    pageErrors.join("\n    "),
  );
} catch (error) {
  failures.push(String(error));
  console.error(error);
} finally {
  page?.close();
  await chrome.close();
  app.stop();
  mock.stop();
}

if (failures.length) {
  console.error(`\n${failures.length} pagination check(s) failed`);
  process.exit(1);
}
console.log("\nAll pagination checks passed");
