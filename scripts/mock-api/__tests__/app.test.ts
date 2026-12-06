/**
 * @jest-environment node
 */
import { createMockApiApp } from "../app.mjs";
import { prepareDataset } from "../datasets.mjs";
import { rawAirports, rawSydney } from "@/test/fixtures";
import { listen, type RunningServer } from "@/test/listen";

const datasets = {
  full: prepareDataset("airports.json", JSON.stringify(rawAirports)),
  alt: prepareDataset("airports-alt.json", JSON.stringify([rawSydney])),
};

let server: RunningServer;
let settings: { delayMs: number; dataset: string };
const log = jest.fn();

beforeEach(async () => {
  settings = { delayMs: 0, dataset: "full" };
  server = await listen(createMockApiApp({ datasets, settings, log }));
});
afterEach(async () => {
  await server.close();
  log.mockReset();
});

const get = (path: string, init?: RequestInit) => fetch(`${server.url}${path}`, init);

describe("v1 GET /flight/refData/airport", () => {
  it("serves the whole dataset with its name in a header", async () => {
    const response = await get("/flight/refData/airport");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(response.headers.get("x-mock-dataset")).toBe("full");
    expect(response.headers.get("x-powered-by")).toBeNull();
    expect(await response.json()).toEqual(rawAirports);
  });

  it("switches dataset and delay per request", async () => {
    const started = Date.now();
    const response = await get("/flight/refData/airport?dataset=alt&delay=60");
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    expect(await response.json()).toEqual([rawSydney]);
  });

  it("rejects invalid options with 400", async () => {
    const response = await get("/flight/refData/airport?delay=-5");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "delay must be a non-negative integer (milliseconds)",
    });
  });

  it("logs each request with its status, time and dataset", async () => {
    await get("/flight/refData/airport");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^GET \/flight\/refData\/airport -> 200 in \d+ms \(dataset: full\)$/),
    );
  });

  it("stops waiting when the client gives up", async () => {
    const controller = new AbortController();
    const request = get("/flight/refData/airport?delay=5000", { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(request).rejects.toThrow();
  });
});

describe("mock settings", () => {
  it("reports the settings and dataset sizes", async () => {
    expect(await (await get("/__mock/settings")).json()).toEqual({
      delayMs: 0,
      dataset: "full",
      datasets: { full: 3, alt: 1 },
    });
  });

  it("changes the defaults until restarted", async () => {
    const response = await get("/__mock/settings?dataset=alt&delay=10", { method: "POST" });
    expect(await response.json()).toMatchObject({ dataset: "alt", delayMs: 10 });
    expect(settings).toEqual({ dataset: "alt", delayMs: 10 });
    expect(log).toHaveBeenCalledWith("Settings changed: dataset=alt, delay=10ms");
    expect(await (await get("/flight/refData/airport")).json()).toEqual([rawSydney]);
  });

  it("rejects invalid settings", async () => {
    const response = await get("/__mock/settings?dataset=huge", { method: "POST" });
    expect(response.status).toBe(400);
    expect(settings.dataset).toBe("full");
  });

  it("marks datasets that are not built", async () => {
    await server.close();
    server = await listen(createMockApiApp({ datasets: { full: datasets.full }, settings, log }));
    expect(await (await get("/health")).json()).toEqual({
      ok: true,
      delayMs: 0,
      dataset: "full",
      datasets: { full: 3, alt: "not built" },
    });
  });
});

describe("unknown routes", () => {
  it("answer 404 with a hint", async () => {
    const response = await get("/nope");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "Not found. Try GET /flight/refData/airport or GET /v2/flight/refData/airport/list",
    });
  });
});
