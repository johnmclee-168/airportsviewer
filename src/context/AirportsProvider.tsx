"use client";
/**
 * AirportsProvider
 * Creates the app's Zustand store (see src/stores/airportsStore.ts) once per
 * mounted app and shares it through React context. It is mounted in the root
 * layout, so the airports, selection and search text survive navigation between
 * the list and detail pages.
 *
 * The provider also owns the store's side effects tied to the component tree:
 * it starts the first load on mount (and cancels it on unmount), and retries a
 * failed load when the browser comes back online.
 *
 * Components read state with `useAirportsStore(selector)`. Each component
 * subscribes only to the slice it selects, so, for example, typing in the
 * search box re-renders the list but not the refresh bar or connectivity banner.
 */
import { createContext, useContext, useEffect, useState } from "react";
import { useStore } from "zustand";
import { createDefaultStore, type AirportsStore as AirportsCache } from "@/lib/airports/cache";
import type { Airport } from "@/lib/airports/types";
import {
  createAirportsStore,
  type AirportsState,
  type AirportsStoreApi,
} from "@/stores/airportsStore";

const AirportsStoreContext = createContext<AirportsStoreApi | null>(null);

export interface AirportsProviderProps {
  children: React.ReactNode;
  /** Injectable for tests; defaults to fetching /api/airports. */
  loader?: (signal: AbortSignal) => Promise<Airport[]>;
  /** Persistent cache; defaults to Cache Storage in the browser. */
  cache?: AirportsCache;
}

export function AirportsProvider({ children, loader, cache }: AirportsProviderProps) {
  // Lazy state initialiser: the store is created exactly once per provider, and
  // later changes to the props are ignored (they are only for tests).
  const [store] = useState(() =>
    createAirportsStore({ loader, cache: cache ?? createDefaultStore() }),
  );

  useEffect(() => {
    const { load, cancel, recover } = store.getState();
    load();
    // `recover` is a no-op unless the last load failed, so the listener can stay
    // attached for the provider's lifetime.
    window.addEventListener("online", recover);
    return () => {
      window.removeEventListener("online", recover);
      // Also covers React Strict Mode's mount → unmount → mount in development:
      // the first load is aborted and the second one owns the store.
      cancel();
    };
  }, [store]);

  return <AirportsStoreContext.Provider value={store}>{children}</AirportsStoreContext.Provider>;
}

/** The raw store, for imperative reads (`getState`) outside rendering. */
export function useAirportsStoreApi(): AirportsStoreApi {
  const store = useContext(AirportsStoreContext);
  if (!store) throw new Error("useAirportsStore must be used within an AirportsProvider");
  return store;
}

/**
 * Subscribe to a slice of the airports store. The component re-renders only when
 * `selector`'s result changes (compared with Object.is). To select several
 * fields at once, wrap an object-returning selector in `useShallow`.
 */
export function useAirportsStore<T>(selector: (state: AirportsState) => T): T {
  return useStore(useAirportsStoreApi(), selector);
}
