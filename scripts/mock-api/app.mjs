/**
 * The Express app of the mock Qantas airports API, without listening or file
 * access, so unit tests can drive it with in-memory datasets.
 *
 * Routes:
 *   GET  /flight/refData/airport   v1: the whole dataset, same path and shape as Qantas
 *   GET  /v2/flight/refData/airport/...  v2: paginated list, search and detail (v2.mjs)
 *   GET  /__mock/settings          current dataset, delay and airport counts
 *   POST /__mock/settings          change the default dataset and/or delay
 *   GET  /health                   liveness check with the current settings
 *
 * Every data response waits for the configured delay (per-request ?delay=
 * overrides it) and is tagged with an X-Mock-Dataset header.
 */
import express from "express";
import { sendAfterDelay } from "./respond.mjs";
import { DATASET_NAMES, resolveOptions } from "./settings.mjs";
import { createV2Router, V2_AIRPORTS_PATH } from "./v2.mjs";

export const AIRPORTS_PATH = "/flight/refData/airport";

/**
 * @param {object} options
 * @param {Record<string, import("./datasets.mjs").Dataset>} options.datasets
 * @param {{delayMs: number, dataset: string}} options.settings  Mutable defaults.
 * @param {(message: string) => void} [options.log]
 */
export function createMockApiApp({ datasets, settings, log = console.log }) {
  const app = express();
  app.disable("x-powered-by");

  const describeSettings = () => ({
    ...settings,
    datasets: Object.fromEntries(
      DATASET_NAMES.map((name) => [name, datasets[name]?.count ?? "not built"]),
    ),
  });

  /** Resolves ?dataset=&delay= for this request, or answers 400 and returns null. */
  const requestOptions = (req, res) => {
    const options = resolveOptions(req.query, settings, datasets);
    if (!options.error) return options;
    res.status(400).json({ error: options.error });
    return null;
  };

  // Log each request with its status and total response time.
  app.use((req, res, next) => {
    const started = Date.now();
    res.on("finish", () => {
      const dataset = res.get("X-Mock-Dataset");
      log(
        `${req.method} ${req.originalUrl} -> ${res.statusCode} in ${Date.now() - started}ms` +
          (dataset ? ` (dataset: ${dataset})` : ""),
      );
    });
    next();
  });

  app.get(AIRPORTS_PATH, (req, res) => {
    const options = requestOptions(req, res);
    if (!options) return;
    sendAfterDelay(res, options.delayMs, () => {
      res.set("X-Mock-Dataset", options.dataset);
      res.type("application/json").send(datasets[options.dataset].body);
    });
  });

  app.use(V2_AIRPORTS_PATH, createV2Router({ datasets, requestOptions }));

  // Inspect or change the default dataset and delay without restarting the server.
  app.get("/__mock/settings", (_req, res) => {
    res.json(describeSettings());
  });

  app.post("/__mock/settings", (req, res) => {
    const options = requestOptions(req, res);
    if (!options) return;
    Object.assign(settings, options);
    log(`Settings changed: dataset=${settings.dataset}, delay=${settings.delayMs}ms`);
    res.json(describeSettings());
  });

  app.get("/health", (_req, res) => {
    res.json({ ok: true, ...describeSettings() });
  });

  app.use((_req, res) => {
    res
      .status(404)
      .json({ error: `Not found. Try GET ${AIRPORTS_PATH} or GET ${V2_AIRPORTS_PATH}/list` });
  });

  return app;
}
