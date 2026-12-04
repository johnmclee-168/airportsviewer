"use client";
/**
 * useHydrated
 * False on the server and during hydration, true afterwards (and on every
 * client-side render after that). Use it to keep client-only data out of the
 * hydration render so the first client render matches the server HTML; React
 * re-renders with `true` straight after hydrating.
 *
 * AirportDetailScreen uses it for list summaries (findSummary), which live in a
 * plain Map that may fill up while the page is still hydrating.
 */
import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;

export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, onClient, onServer);
}
