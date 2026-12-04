/**
 * Loads the mock datasets (see DATASET_FILES) from the mocks/ folder once at
 * start-up. Each dataset keeps its raw JSON text, so the v1 endpoint can send it
 * byte for byte without re-serialising 5 MB on every request.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DATASET_FILES } from "./settings.mjs";

/**
 * @typedef {object} Dataset
 * @property {string} file   File name under mocks/.
 * @property {string} body   Raw JSON text, sent as is by the v1 endpoint.
 * @property {number} count  Number of airports.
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
  return { file, body, count: records.length };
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
