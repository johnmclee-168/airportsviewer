"use client";
/**
 * React bindings for the framework-free v2 stores:
 * - useFeedSnapshot(feed): the feed's current snapshot, re-rendering on change.
 * - useAirportDetail(details, code): one airport's detail entry; starts loading
 *   it on mount and whenever the code changes.
 * Both use useSyncExternalStore, so React never renders a torn (half-updated) view.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { AirportDetails, DetailEntry } from "@/lib/airports/v2/details";
import type { AirportFeed, FeedSnapshot } from "@/lib/airports/v2/feed";

export function useFeedSnapshot(feed: AirportFeed): FeedSnapshot {
  return useSyncExternalStore(feed.subscribe, feed.getSnapshot, feed.getSnapshot);
}

export function useAirportDetail(details: AirportDetails, code: string): DetailEntry | undefined {
  const getSnapshot = useCallback(() => details.peek(code), [details, code]);
  const entry = useSyncExternalStore(details.subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    void details.load(code);
  }, [details, code]);
  return entry;
}
