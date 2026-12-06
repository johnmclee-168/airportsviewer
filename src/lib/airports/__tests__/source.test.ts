/**
 * @jest-environment node
 */
import {
  getAirports,
  QANTAS_AIRPORTS_URL,
  resetAirportsMemo,
  resolveSource,
  UpstreamError,
  type SourceEnv,
} from "../source";
import { rawAirports } from "@/test/fixtures";

const liveEnv: SourceEnv = { AIRPORTS_SOURCE: "live" };

function mockFetch(impl: () => Promise<Response>) {
  return jest.spyOn(global, "fetch").mockImplementation(impl);
}

afterEach(() => {
  jest.restoreAllMocks();
  resetAirportsMemo();
});

describe("resolveSource", () => {
  it("defaults to the live API", () => {
    expect(resolveSource({})).toBe("live");
  });

  it("uses the mock when AIRPORTS_SOURCE=mock", () => {
    expect(resolveSource({ AIRPORTS_SOURCE: "mock" })).toBe("mock");
  });
});

describe("getAirports (mock)", () => {
  it("reads and normalises the local snapshot", async () => {
    const fetchSpy = mockFetch(() => Promise.reject(new Error("should not be called")));
    const airports = await getAirports({ AIRPORTS_SOURCE: "mock" });
    expect(airports.length).toBeGreaterThan(1000);
    expect(airports.find((a) => a.code === "SYD")?.country.name).toBe("Australia");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("getAirports (live)", () => {
  it("fetches and normalises the upstream payload", async () => {
    const fetchSpy = mockFetch(async () => Response.json(rawAirports));
    const airports = await getAirports(liveEnv);
    expect(fetchSpy).toHaveBeenCalledWith(QANTAS_AIRPORTS_URL, expect.any(Object));
    expect(airports.map((a) => a.code)).toEqual(["AAB", "LHR", "SYD"]);
  });

  it("memoises the upstream response", async () => {
    const fetchSpy = mockFetch(async () => Response.json(rawAirports));
    await getAirports(liveEnv);
    await getAirports(liveEnv);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("throws an UpstreamError on a non-OK status", async () => {
    mockFetch(async () => new Response("nope", { status: 503 }));
    await expect(getAirports(liveEnv)).rejects.toMatchObject({
      name: "UpstreamError",
      status: 503,
    });
  });

  it("throws an UpstreamError when the network fails", async () => {
    mockFetch(() => Promise.reject(new TypeError("fetch failed")));
    await expect(getAirports(liveEnv)).rejects.toBeInstanceOf(UpstreamError);
  });

  it("can simulate a failure without calling the network", async () => {
    const fetchSpy = mockFetch(async () => Response.json(rawAirports));
    await expect(getAirports({ AIRPORTS_SIMULATE_FAILURE: "1" })).rejects.toMatchObject({
      name: "UpstreamError",
      status: 503,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("throws an UpstreamError on an unexpected payload", async () => {
    mockFetch(async () => Response.json({ not: "an array" }));
    await expect(getAirports(liveEnv)).rejects.toThrow(/unexpected payload/);
  });
});

describe("getAirports (live): concurrency and expiry", () => {
  const HOUR = 60 * 60 * 1000;

  /** A fetch that only settles when the test says so. */
  function controllableFetch() {
    const pending: Array<{ resolve: (r: Response) => void; reject: (e: unknown) => void }> = [];
    const spy = mockFetch(
      () => new Promise<Response>((resolve, reject) => pending.push({ resolve, reject })),
    );
    return { spy, pending };
  }

  it("shares one upstream fetch between concurrent cold requests", async () => {
    const { spy, pending } = controllableFetch();
    const requests = Array.from({ length: 10 }, () => getAirports(liveEnv));
    expect(spy).toHaveBeenCalledTimes(1);

    pending[0].resolve(Response.json(rawAirports));
    const results = await Promise.all(requests);
    expect(new Set(results).size).toBe(1); // Everyone got the same array.
    expect(results[0].map((a) => a.code)).toEqual(["AAB", "LHR", "SYD"]);
  });

  it("shares a failure between concurrent requests, then retries on the next one", async () => {
    const { spy, pending } = controllableFetch();
    const requests = Array.from({ length: 5 }, () => getAirports(liveEnv));
    pending[0].reject(new TypeError("fetch failed"));
    const outcomes = await Promise.allSettled(requests);
    expect(outcomes.every((o) => o.status === "rejected")).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);

    const retry = getAirports(liveEnv);
    expect(spy).toHaveBeenCalledTimes(2); // The failure was not cached.
    pending[1].resolve(Response.json(rawAirports));
    await expect(retry).resolves.toHaveLength(3);
  });

  it("refreshes an expired list with one fetch for concurrent requests", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0);
    const { spy, pending } = controllableFetch();
    const first = getAirports(liveEnv);
    pending[0].resolve(Response.json(rawAirports));
    await first;

    now.mockReturnValue(HOUR + 1);
    const requests = Array.from({ length: 5 }, () => getAirports(liveEnv));
    expect(spy).toHaveBeenCalledTimes(2);
    pending[1].resolve(Response.json(rawAirports.slice(0, 1)));
    for (const result of await Promise.all(requests)) expect(result).toHaveLength(1);
  });

  it("serves the expired list when its refresh fails", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const now = jest.spyOn(Date, "now").mockReturnValue(0);
    const { pending } = controllableFetch();
    const first = getAirports(liveEnv);
    pending[0].resolve(Response.json(rawAirports));
    const original = await first;

    now.mockReturnValue(HOUR + 1);
    const refresh = getAirports(liveEnv);
    pending[1].resolve(new Response("down", { status: 503 }));
    await expect(refresh).resolves.toBe(original);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/serving the expired list/),
      expect.any(UpstreamError),
    );
  });

  it("resetAirportsMemo() also forgets an in-flight fetch", async () => {
    const { spy } = controllableFetch();
    void getAirports(liveEnv);
    resetAirportsMemo();
    void getAirports(liveEnv);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
