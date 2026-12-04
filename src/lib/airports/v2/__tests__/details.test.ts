import { AirportsError } from "../../client";
import type { Airport } from "../../types";
import type { Fetched } from "../client";
import { AirportDetails, type DetailLoader } from "../details";
import { deferred } from "@/test/render";
import { fresh } from "@/test/fakeApi";
import { london, sydney } from "@/test/fixtures";

function setup(impl?: DetailLoader) {
  const loader = jest.fn<ReturnType<DetailLoader>, [string]>(
    impl ?? (async (code) => fresh(code === "SYD" ? sydney : code === "LHR" ? london : null)),
  );
  return { loader, details: new AirportDetails(loader) };
}

describe("AirportDetails", () => {
  it("loads an airport once and serves it from memory afterwards", async () => {
    const { loader, details } = setup();
    expect(details.peek("SYD")).toBeUndefined();
    const entry = await details.load("syd");
    expect(entry).toEqual({ status: "ready", airport: sydney, stale: null });
    expect(details.peek(" Syd ")).toBe(entry);
    expect(await details.load("SYD")).toBe(entry);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledWith("SYD");
  });

  it("shares one request between concurrent loads and prefetches", async () => {
    const request = deferred<Fetched<Airport | null>>();
    const { loader, details } = setup(() => request.promise);
    details.prefetch("LHR");
    const pending = details.load("lhr");
    expect(details.peek("LHR")).toEqual({ status: "loading" });
    request.resolve(fresh(london));
    expect(await pending).toMatchObject({ status: "ready", airport: london });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("remembers codes that do not exist", async () => {
    const { loader, details } = setup();
    expect(await details.load("XYZ")).toEqual({ status: "missing" });
    await details.load("XYZ");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("marks airports served from the offline cache as stale", async () => {
    const offline = new AirportsError("offline");
    const { details } = setup(async () => ({
      value: sydney,
      fromCache: true,
      savedAt: 1234,
      error: offline,
    }));
    expect(await details.load("SYD")).toEqual({
      status: "ready",
      airport: sydney,
      stale: { savedAt: 1234, reason: offline },
    });
  });

  it("stores failures as AirportsErrors and retries them on the next load", async () => {
    const { loader, details } = setup();
    loader.mockRejectedValueOnce(new Error("boom"));
    expect(await details.load("SYD")).toMatchObject({
      status: "error",
      error: { kind: "invalid", detail: "boom" },
    });
    expect(await details.load("SYD")).toMatchObject({ status: "ready" });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("forgets failures on request and notifies subscribers", async () => {
    const { loader, details } = setup();
    loader.mockRejectedValueOnce(new AirportsError("offline"));
    await details.load("SYD");
    await details.load("LHR");
    const listener = jest.fn();
    const unsubscribe = details.subscribe(listener);

    details.forgetFailures();
    expect(details.peek("SYD")).toBeUndefined();
    expect(details.peek("LHR")).toMatchObject({ status: "ready" });
    expect(listener).toHaveBeenCalledTimes(1);

    details.forgetFailures(); // nothing left to forget: no notification
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    await details.load("SYD");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
