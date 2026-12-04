"use client";
/**
 * useDebouncedValue
 * Returns `value` once it has stopped changing for `delayMs`. The list uses it
 * so typing "sydney" sends one search request, not six. A delay of 0 still
 * defers by one tick, which keeps the update order predictable.
 */
import { useEffect, useState } from "react";

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
