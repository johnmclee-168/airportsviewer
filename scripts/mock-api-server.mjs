#!/usr/bin/env node
/**
 * Local mock of the Qantas airports API, built with Express.
 *
 * Serves mock airports at the same path as the real endpoint
 * (GET /flight/refData/airport), so the app can be pointed at it with
 * AIRPORTS_UPSTREAM_URL and exercise its real network code path.
 *
 * It also serves a paginated v2 API that the real endpoint does not have yet
 * (point the app at it with AIRPORTS_V2_UPSTREAM_URL; see scripts/mock-api/v2.mjs
 * and doc/v2-api.md):
 *   GET /v2/flight/refData/airport/list?page=1&pageSize=50   simple list
 *   GET /v2/flight/refData/airport?page=1                    full records
 *   GET /v2/flight/refData/airport/search?q=syd&type=international
 *   GET /v2/flight/refData/airport/SYD                       one airport
 *
 * The v2 rules live in src/lib/airports/v2/query.ts, which Node loads directly
 * with its built-in TypeScript type stripping (Node >= 22.18). `npm run
 * mock:server` passes --disable-warning=MODULE_TYPELESS_PACKAGE_JSON to silence
 * the notice that the .ts file is parsed as an ES module.
 *
 * This file only reads the environment, loads the datasets and starts listening;
 * the routes live in scripts/mock-api/ (app.mjs), where unit tests cover them.
 *
 * Datasets:
 *   full  mocks/airports.json      Snapshot of the real API (7,189 airports)
 *   alt   mocks/airports-alt.json  AU + NZ only, names suffixed " (alt)" (578 airports;
 *                                  build with `npm run mock:build-alt`)
 *
 * Environment variables:
 *   MOCK_API_PORT       Port to listen on (default 4000)
 *   MOCK_API_DELAY_MS   Response time in milliseconds for every request (default 0)
 *   MOCK_API_DATASET    Dataset to serve: full | alt (default full)
 *
 * Per request, query parameters override them:
 *   GET /flight/refData/airport?delay=8000&dataset=alt
 *
 * While running, change the defaults without a restart:
 *   curl -X POST "http://localhost:4000/__mock/settings?dataset=alt&delay=5000"
 *   curl http://localhost:4000/__mock/settings
 *
 * Usage: npm run mock:server
 *        MOCK_API_DELAY_MS=5000 MOCK_API_DATASET=alt npm run mock:server
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AIRPORTS_PATH, createMockApiApp } from "./mock-api/app.mjs";
import { V2_AIRPORTS_PATH } from "./mock-api/v2.mjs";
import { loadDatasets } from "./mock-api/datasets.mjs";
import { DATASET_FILES, readStartupSettings } from "./mock-api/settings.mjs";

const MOCKS = resolve(dirname(fileURLToPath(import.meta.url)), "../mocks");

let startup;
try {
  startup = readStartupSettings(process.env);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const { port, ...settings } = startup;

// Load every available dataset once at start-up; they never change while running.
const datasets = await loadDatasets(MOCKS);
if (!datasets[settings.dataset]) {
  console.error(
    `MOCK_API_DATASET=${settings.dataset} but mocks/${DATASET_FILES[settings.dataset]}`,
  );
  console.error(`is missing. Build it with: npm run mock:build-alt`);
  process.exit(1);
}

createMockApiApp({ datasets, settings }).listen(port, () => {
  console.log(`Mock Qantas API: http://localhost:${port}${AIRPORTS_PATH}`);
  console.log(`Paginated v2:   http://localhost:${port}${V2_AIRPORTS_PATH}/list?page=1`);
  console.log(
    `Serving dataset "${settings.dataset}" (${datasets[settings.dataset].count} airports) ` +
      `with a ${settings.delayMs}ms response time`,
  );
  console.log(
    `Change settings: curl -X POST "http://localhost:${port}/__mock/settings?dataset=alt&delay=5000"`,
  );
});
