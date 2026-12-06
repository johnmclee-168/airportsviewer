import { AirportsError, requestJson, toAirportsError } from "../client";

type Body = { items: number[] };
const isBody = (body: unknown): body is Body => Array.isArray((body as Body | null)?.items);
const get = (signal?: AbortSignal) =>
  requestJson("/api/test", { signal, validate: isBody, describe: (b) => `${b.items.length}` });

function respond(body: unknown, init: { status?: number; statusText?: string } = {}) {
  const status = init.status ?? 200;
  global.fetch = jest.fn().mockResolvedValue({
    ok: status < 400,
    status,
    statusText: init.statusText ?? "",
    json: async () => body,
  });
}

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
}

afterEach(() => setOnline(true));

describe("requestJson", () => {
  it("requests the URL as JSON and returns a valid body", async () => {
    respond({ items: [1, 2] });
    await expect(get()).resolves.toEqual({ items: [1, 2] });
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/test",
      expect.objectContaining({ headers: { Accept: "application/json" } }),
    );
  });

  it("reports a server error with the API's message and status", async () => {
    respond({ error: "Airports service responded with 503" }, { status: 502 });
    const error = await get().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AirportsError);
    expect(error).toMatchObject({
      kind: "server",
      status: 502,
      detail: "Airports service responded with 503",
      title: "Airports are unavailable",
    });
  });

  it("falls back to the HTTP status when the error body is not JSON", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    });
    await expect(get()).rejects.toMatchObject({
      kind: "server",
      detail: "HTTP 500 Internal Server Error",
    });
  });

  it("reports a body of the wrong shape as invalid", async () => {
    respond({ nope: true });
    await expect(get()).rejects.toMatchObject({
      kind: "invalid",
      detail: "Response did not have the expected shape",
    });
  });

  it("reports a network failure", async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(get()).rejects.toMatchObject({ kind: "network", detail: "Failed to fetch" });
  });

  it("reports a non-Error rejection as a network failure", async () => {
    global.fetch = jest.fn().mockRejectedValue("connection reset");
    await expect(get()).rejects.toMatchObject({ kind: "network", detail: "connection reset" });
  });

  it("reports offline without calling the network", async () => {
    setOnline(false);
    global.fetch = jest.fn();
    await expect(get()).rejects.toMatchObject({ kind: "offline", title: "You're offline" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("reports offline when the connection drops during the request", async () => {
    global.fetch = jest.fn().mockImplementation(async () => {
      setOnline(false);
      throw new TypeError("Failed to fetch");
    });
    await expect(get()).rejects.toMatchObject({ kind: "offline" });
  });

  it("reports a timeout when the request takes too long", async () => {
    jest.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort());
    global.fetch = jest.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(get()).rejects.toMatchObject({ kind: "timeout" });
    jest.restoreAllMocks();
  });

  it("rethrows caller aborts untouched", async () => {
    const controller = new AbortController();
    controller.abort();
    const abortError = new DOMException("aborted", "AbortError");
    global.fetch = jest.fn().mockRejectedValue(abortError);
    await expect(get(controller.signal)).rejects.toBe(abortError);
  });

  it("logs requests to the console outside tests", async () => {
    const env = process.env as Record<string, string>;
    const nodeEnv = env.NODE_ENV;
    env.NODE_ENV = "development";
    const info = jest.spyOn(console, "info").mockImplementation(() => undefined);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ "X-Airports-Source": "mock" }),
        json: async () => ({ items: [1] }),
      });
      await get();
      expect(info).toHaveBeenLastCalledWith(
        expect.stringMatching(/^\[airports\] GET \/api\/test -> 200 in \d+ms, 1 \(source: mock\)$/),
      );
      respond({ nope: true }, { status: 503 });
      await get().catch(() => undefined);
      expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/-> 503 .*\(source: unknown\)/));
      respond({ nope: true });
      await requestJson("/api/plain", { validate: isBody }).catch(() => undefined);
      expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/invalid payload/));
    } finally {
      env.NODE_ENV = nodeEnv;
      jest.restoreAllMocks();
    }
  });
});

describe("toAirportsError", () => {
  it("passes AirportsErrors through", () => {
    const error = new AirportsError("offline");
    expect(toAirportsError(error)).toBe(error);
  });

  it("wraps anything else", () => {
    expect(toAirportsError("weird")).toMatchObject({ kind: "invalid", detail: "weird" });
    expect(toAirportsError(new Error("boom"))).toMatchObject({ kind: "invalid", detail: "boom" });
  });
});
