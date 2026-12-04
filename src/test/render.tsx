/**
 * Test helper: renders UI inside an AirportsProvider backed by an in-memory
 * fake of the /api/v2 routes (see fakeApi.ts), an in-memory offline cache and
 * no search debounce, so tests run fast and deterministically.
 */
import { render, type RenderOptions } from "@testing-library/react";
import { AirportsProvider } from "@/context/AirportsProvider";
import { memoryCache, type ResponseCache } from "@/lib/airports/v2/responseCache";
import { fakeApi, type FakeApi } from "./fakeApi";

export interface ProviderRenderOptions extends Omit<RenderOptions, "wrapper"> {
  api?: FakeApi;
  cache?: ResponseCache;
  searchDelayMs?: number;
}

export function renderWithAirports(
  ui: React.ReactElement,
  {
    api = fakeApi(),
    cache = memoryCache(),
    searchDelayMs = 0,
    ...options
  }: ProviderRenderOptions = {},
) {
  const result = render(ui, {
    wrapper: ({ children }) => (
      <AirportsProvider
        loadPage={api.loadPage}
        loadDetail={api.loadDetail}
        cache={cache}
        searchDelayMs={searchDelayMs}
      >
        {children}
      </AirportsProvider>
    ),
    ...options,
  });
  return { ...result, api };
}

/** A promise you can resolve/reject from the outside, for asserting loading states. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
