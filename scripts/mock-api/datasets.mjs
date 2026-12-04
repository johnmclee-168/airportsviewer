/**
 * Loads the mock datasets (see DATASET_FILES) from the mocks/ folder once at
 * start-up and prepares them for both API versions:
 * - v1 sends the raw JSON text byte for byte, without re-serialising 5 MB on
 *   every request;
 * - v2 pages through the records in listing order (name, then code) and searches
 *   them with an index built once here.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { byNameThenCode, createSearchIndex } from "../../src/lib/airports/v2/query.ts";
import { DATASET_FILES } from "./settings.mjs";

/** @typedef {import("../../src/lib/airports/types").RawAirport} RawAirport */

/**
 * Maps a raw Qantas airport record onto the fields v2 search and filters use.
 * @param {Partial<RawAirport>} raw
 * @returns {import("../../src/lib/airports/v2/query").SearchFields}
 */
export function searchFieldsOf(raw) {
  return {
    code: raw.airportCode,
    name: raw.airportName,
    city: raw.city?.cityName ?? raw.airportName,
    countryCode: raw.country?.countryCode ?? "",
    countryName: raw.country?.countryName ?? "",
    regionCode: raw.region?.regionCode ?? "",
    international: Boolean(raw.internationalAirport),
    domestic: Boolean(raw.domesticAirport),
    regional: Boolean(raw.regionalAirport),
  };
}

/**
 * The v2 "simple list" item: just what a list row shows (code, name, city and
 * country), in the same nested shape as the full record so clients can share
 * their parsing. About 150 bytes instead of about 550.
 * @param {Partial<RawAirport>} raw
 */
export function toSummary(raw) {
  return {
    airportCode: raw.airportCode,
    airportName: raw.airportName,
    city: { cityCode: raw.city?.cityCode, cityName: raw.city?.cityName },
    country: { countryCode: raw.country?.countryCode, countryName: raw.country?.countryName },
  };
}

const nameAndCode = (raw) => ({ name: raw.airportName, code: raw.airportCode });

/**
 * @typedef {object} Dataset
 * @property {string} file   File name under mocks/.
 * @property {string} body   Raw JSON text, sent as is by the v1 endpoint.
 * @property {number} count  Number of airports.
 * @property {RawAirport[]} records  Raw records in listing order (name, then code).
 * @property {ReturnType<typeof toSummary>[]} summaries  toSummary() of each record, same order.
 * @property {import("../../src/lib/airports/v2/query").SearchIndex<RawAirport>} index
 *   Search index over `records`.
 */

/**
 * Prepares one dataset for serving from its file name and JSON text.
 * @param {string} file
 * @param {string} body
 * @returns {Dataset}
 */
export function prepareDataset(file, body) {
  const records = JSON.parse(body);
  if (!Array.isArray(records)) throw new Error(`mocks/${file} must contain a JSON array`);
  // Sort once into listing order (the file is in code order); every v2 page is a slice of this.
  const ordered = [...records].sort((a, b) => byNameThenCode(nameAndCode(a), nameAndCode(b)));
  return {
    file,
    // v1 sends this text untouched (original code order and formatting).
    body,
    count: records.length,
    records: ordered,
    // Built once so /list pages are slices, with no per-request mapping.
    summaries: ordered.map(toSummary),
    // Accent/case folding done once; each search is then a single cheap pass.
    index: createSearchIndex(ordered, searchFieldsOf),
  };
}

/**
 * Reads every dataset that exists in `mocksDir`. A missing file only logs a
 * warning (the alt dataset is optional); any other read or parse error throws.
 * @param {string} mocksDir
 * @param {{ files?: Record<string, string>, warn?: (message: string) => void }} [options]
 * @returns {Promise<Record<string, Dataset>>}
 */
export async function loadDatasets(mocksDir, { files = DATASET_FILES, warn = console.warn } = {}) {
  /** @type {Record<string, Dataset>} */
  const datasets = {};
  for (const [name, file] of Object.entries(files)) {
    try {
      datasets[name] = prepareDataset(file, await readFile(resolve(mocksDir, file), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      warn(`Dataset "${name}" unavailable: mocks/${file} not found`);
    }
  }
  return datasets;
}
