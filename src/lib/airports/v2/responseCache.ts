/**
 * Persistent, per-URL cache of v2 API responses, for offline use.
 *
 * Every successful list page and airport detail is saved in the browser's Cache
 * Storage with the time it was fetched. When a later request fails (offline,
 * timeout, server down), the v2 client serves the saved copy instead and says
 * how old it is. Pages are small (~6 KB), so the whole list fits in about 1 MB
 * even if every page is visited.
 *
 * Search results are not saved here: queries are open-ended, and offline search
 * would only ever see a few of them.
 */

export const API_CACHE_NAME = "airports-api-v2";
const KEY_PREFIX = "/__cache__";

/** One saved response: the parsed JSON body and when it came from the network. */
export interface CachedEntry<T> {
  value: T;
  /** Epoch milliseconds when the value was fetched from the network. */
  savedAt: number;
}

/**
 * Storage for responses, keyed by request URL (e.g. "/api/v2/airports?page=2&pageSize=50").
 * Implementations never throw: a failed read is a miss, a failed write is ignored.
 */
export interface ResponseCache {
  /** The saved entry for `key`, or null if there is none (or it can't be read). */
  read<T>(key: string): Promise<CachedEntry<T> | null>;
  /** Saves `value` under `key`, stamped with `savedAt` (default: now). Overwrites. */
  write<T>(key: string, value: T, savedAt?: number): Promise<void>;
  /** Removes every entry. */
  clear(): Promise<void>;
}

/** In-memory cache for SSR, browsers without Cache Storage, and tests. */
export function memoryCache(): ResponseCache {
  const entries = new Map<string, CachedEntry<unknown>>();
  return {
    // Async like Cache Storage, so callers can't tell the two apart.
    read: async <T>(key: string) => (entries.get(key) as CachedEntry<T> | undefined) ?? null,
    write: async (key, value, savedAt = Date.now()) => {
      entries.set(key, { value, savedAt });
    },
    clear: async () => entries.clear(),
  };
}

/** Guards against entries written by an older version or tampered with in DevTools. */
function isCachedEntry(value: unknown): value is CachedEntry<unknown> {
  const candidate = value as CachedEntry<unknown> | null;
  return Boolean(candidate && "value" in candidate && typeof candidate.savedAt === "number");
}

/** Cache Storage-backed cache. Every failure is swallowed: caching is best-effort. */
export function createCacheStorageCache(
  cacheStorage: CacheStorage,
  name = API_CACHE_NAME,
): ResponseCache {
  // Keys live under /__cache__ so they can never be confused with real requests.
  const keyFor = (key: string) => `${KEY_PREFIX}${key}`;
  return {
    /** Looks the URL up in Cache Storage and parses the saved { value, savedAt } JSON. */
    async read<T>(key: string) {
      try {
        // open() creates the cache on first use; match() resolves undefined on a miss.
        const response = await (await cacheStorage.open(name)).match(keyFor(key));
        if (!response) return null;
        const body: unknown = await response.json();
        // Anything unexpected counts as a miss rather than crashing the caller.
        return isCachedEntry(body) ? (body as CachedEntry<T>) : null;
      } catch {
        return null;
      }
    },
    /**
     * Stores { value, savedAt } as a JSON Response. The timestamp travels inside
     * the body (not a header) so it survives any Response handling unchanged.
     */
    async write(key, value, savedAt = Date.now()) {
      try {
        const cache = await cacheStorage.open(name);
        // put() replaces any previous entry for the same key: newest response wins.
        await cache.put(
          keyFor(key),
          new Response(JSON.stringify({ value, savedAt }), {
            headers: { "Content-Type": "application/json" },
          }),
        );
      } catch {
        // Quota exceeded or storage disabled (e.g. private mode): carry on without it.
      }
    },
    /** Deletes the whole named cache (it is re-created on the next write). */
    async clear() {
      try {
        await cacheStorage.delete(name);
      } catch {
        // Nothing to clear.
      }
    },
  };
}

/** Cache Storage in the browser, otherwise memory. */
export function createDefaultCache(): ResponseCache {
  // `caches` only exists in secure contexts (https or localhost) and not during SSR.
  if (typeof window !== "undefined" && "caches" in window) {
    return createCacheStorageCache(window.caches);
  }
  return memoryCache();
}
