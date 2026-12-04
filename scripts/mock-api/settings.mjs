/**
 * Settings of the Express mock API: which dataset to serve and how long to wait
 * before answering. They come from environment variables at start-up, can be
 * overridden per request with ?dataset=&delay= query parameters, and can be
 * changed while running through POST /__mock/settings.
 */

/** Dataset name -> file under mocks/. */
export const DATASET_FILES = {
  full: "airports.json",
  alt: "airports-alt.json",
};
export const DATASET_NAMES = Object.keys(DATASET_FILES);

/** Parses a non-negative integer; returns undefined when absent and null when invalid. */
export function parseDelay(value) {
  if (value === undefined || value === "") return undefined;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

export function isDataset(name) {
  return typeof name === "string" && Object.hasOwn(DATASET_FILES, name);
}

/** Parses a dataset name; returns undefined when absent and null when unknown. */
export function parseDatasetName(value) {
  if (value === undefined || value === "") return undefined;
  return isDataset(value) ? value : null;
}

/**
 * Reads MOCK_API_PORT, MOCK_API_DELAY_MS and MOCK_API_DATASET.
 * Throws an Error naming the bad variable, so the server can exit with a clear message.
 */
export function readStartupSettings(env) {
  const read = (name, parse, fallback) => {
    const value = parse(env[name]);
    if (value === null) throw new Error(`${name} has an invalid value: "${env[name]}"`);
    return value ?? fallback;
  };
  return {
    port: read("MOCK_API_PORT", parseDelay, 4000),
    delayMs: read("MOCK_API_DELAY_MS", parseDelay, 0),
    dataset: read("MOCK_API_DATASET", parseDatasetName, "full"),
  };
}

/**
 * Validates the dataset/delay query parameters of a request against the loaded
 * datasets. Returns { error } for a 400 response, or the resolved
 * { delayMs, dataset }, falling back to the current settings.
 */
export function resolveOptions(query, fallback, datasets) {
  const delayMs = parseDelay(query.delay);
  if (delayMs === null) return { error: "delay must be a non-negative integer (milliseconds)" };
  const dataset = query.dataset ?? fallback.dataset;
  if (!isDataset(dataset)) return { error: `dataset must be one of: ${DATASET_NAMES.join(", ")}` };
  if (!datasets[dataset]) {
    return { error: `dataset "${dataset}" is not built. Run: npm run mock:build-alt` };
  }
  return { delayMs: delayMs ?? fallback.delayMs, dataset };
}
