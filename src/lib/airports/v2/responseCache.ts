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

export interface CachedEntry<T> {
  value: T;
  /** Epoch milliseconds when the value was fetched from the network. */
  savedAt: number;
}

export interface ResponseCache {
  read<T>(key: string): Promise<CachedEntry<T> | null>;
  write<T>(key: string, value: T, savedAt?: number): Promise<void>;
  clear(): Promise<void>;
}

/** In-memory cache for SSR, browsers without Cache Storage, and tests. */
export function memoryCache(): ResponseCache {
  const entries = new Map<string, CachedEntry<unknown>>();
  return {
    read: async <T>(key: string) => (entries.get(key) as CachedEntry<T> | undefined) ?? null,
    write: async (key, value, savedAt = Date.now()) => {
      entries.set(key, { value, savedAt });
    },
    clear: async () => entries.clear(),
  };
}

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
    async read<T>(key: string) {
      try {
        const response = await (await cacheStorage.open(name)).match(keyFor(key));
        if (!response) return null;
        const body: unknown = await response.json();
        return isCachedEntry(body) ? (body as CachedEntry<T>) : null;
      } catch {
        return null;
      }
    },
    async write(key, value, savedAt = Date.now()) {
      try {
        const cache = await cacheStorage.open(name);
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
  if (typeof window !== "undefined" && "caches" in window) {
    return createCacheStorageCache(window.caches);
  }
  return memoryCache();
}
