"use client";
/**
 * React bindings for the framework-free v2 stores:
 * - useFeedSnapshot(feed): the feed's current snapshot, re-rendering on change.
 * - useAirportDetail(details, code): one airport's detail entry; starts loading
 *   it on mount and whenever the code changes.
 * Both use useSyncExternalStore, so React never renders a torn (half-updated) view.
 *
 * Hydration: the server never loads airports, so it renders every feed as
 * loading and every detail as unknown. The third argument of
 * useSyncExternalStore (the server snapshot) says exactly that, and React uses
 * it for the hydration render too. This matters because data often arrives
 * *during* hydration: the provider in the layout hydrates first and starts
 * fetching, and the page (AirportList, AirportDetailScreen) may hydrate after the
 * first page is back. Reading the live snapshot then would render the list over
 * the server's loading screen and fail hydration. React re-renders with the
 * live snapshot straight after hydrating, so loaded data still shows at once.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { AirportDetails, DetailEntry } from "@/lib/airports/v2/details";
import { INITIAL_FEED_SNAPSHOT, type AirportFeed, type FeedSnapshot } from "@/lib/airports/v2/feed";

const serverFeedSnapshot = () => INITIAL_FEED_SNAPSHOT;
const serverDetailSnapshot = () => undefined;

export function useFeedSnapshot(feed: AirportFeed): FeedSnapshot {
  return useSyncExternalStore(feed.subscribe, feed.getSnapshot, serverFeedSnapshot);
}

export function useAirportDetail(details: AirportDetails, code: string): DetailEntry | undefined {
  const getSnapshot = useCallback(() => details.peek(code), [details, code]);
  const entry = useSyncExternalStore(details.subscribe, getSnapshot, serverDetailSnapshot);
  useEffect(() => {
    void details.load(code);
  }, [details, code]);
  return entry;
}
