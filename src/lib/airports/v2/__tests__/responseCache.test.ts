import {
  API_CACHE_NAME,
  createCacheStorageCache,
  createDefaultCache,
  memoryCache,
} from "../responseCache";

/** Minimal in-memory CacheStorage double (jsdom has no Cache Storage API). */
function fakeCacheStorage() {
  const caches = new Map<string, Map<string, string>>();
  const open = jest.fn(async (name: string) => {
    if (!caches.has(name)) caches.set(name, new Map());
    const store = caches.get(name)!;
    return {
      match: async (key: string) => {
        const body = store.get(key);
        return body === undefined ? undefined : { json: async () => JSON.parse(body) };
      },
      put: async (key: string, response: { text: () => Promise<string> }) => {
        store.set(key, await response.text());
      },
    } as unknown as Cache;
  });
  const storage = {
    open,
    delete: jest.fn(async (name: string) => caches.delete(name)),
  } as unknown as CacheStorage;
  return { storage, caches, open };
}

// jsdom lacks a global Response; the cache only needs text() from it.
beforeAll(() => {
  if (typeof Response === "undefined") {
    (global as unknown as { Response: unknown }).Response = class {
      constructor(private body: string) {}
      text = async () => this.body;
    };
  }
});

describe("memoryCache", () => {
  it("stores, reads and clears entries", async () => {
    const cache = memoryCache();
    await expect(cache.read("/a")).resolves.toBeNull();
    await cache.write("/a", { n: 1 }, 42);
    await expect(cache.read("/a")).resolves.toEqual({ value: { n: 1 }, savedAt: 42 });
    await cache.write("/b", 2);
    await expect(cache.read("/b")).resolves.toMatchObject({ savedAt: expect.any(Number) });
    await cache.clear();
    await expect(cache.read("/a")).resolves.toBeNull();
  });
});

describe("createCacheStorageCache", () => {
  it("round-trips values under a /__cache__ key in its own cache", async () => {
    const { storage, caches } = fakeCacheStorage();
    const cache = createCacheStorageCache(storage);
    await cache.write("/api/v2/airports?page=1", { airports: [] }, 1000);
    expect([...caches.get(API_CACHE_NAME)!.keys()]).toEqual(["/__cache__/api/v2/airports?page=1"]);
    await expect(cache.read("/api/v2/airports?page=1")).resolves.toEqual({
      value: { airports: [] },
      savedAt: 1000,
    });
    await expect(cache.read("/missing")).resolves.toBeNull();
  });

  it("ignores entries in an unexpected format", async () => {
    const { storage, caches } = fakeCacheStorage();
    const cache = createCacheStorageCache(storage, "test");
    await cache.write("/a", 1);
    caches.get("test")!.set("/__cache__/a", JSON.stringify({ nope: true }));
    await expect(cache.read("/a")).resolves.toBeNull();
  });

  it("deletes its cache on clear", async () => {
    const { storage, caches } = fakeCacheStorage();
    const cache = createCacheStorageCache(storage);
    await cache.write("/a", 1);
    await cache.clear();
    expect(caches.has(API_CACHE_NAME)).toBe(false);
  });

  it("never throws when storage fails (e.g. quota or private mode)", async () => {
    const broken = {
      open: jest.fn().mockRejectedValue(new Error("SecurityError")),
      delete: jest.fn().mockRejectedValue(new Error("SecurityError")),
    } as unknown as CacheStorage;
    const cache = createCacheStorageCache(broken);
    await expect(cache.write("/a", 1)).resolves.toBeUndefined();
    await expect(cache.read("/a")).resolves.toBeNull();
    await expect(cache.clear()).resolves.toBeUndefined();
  });
});

describe("createDefaultCache", () => {
  it("uses Cache Storage when the browser has it", async () => {
    const { storage, open } = fakeCacheStorage();
    Object.defineProperty(window, "caches", { configurable: true, value: storage });
    try {
      await createDefaultCache().write("/a", 1);
      expect(open).toHaveBeenCalledWith(API_CACHE_NAME);
    } finally {
      delete (window as { caches?: CacheStorage }).caches;
    }
  });

  it("falls back to memory without Cache Storage", async () => {
    const cache = createDefaultCache();
    await cache.write("/a", 1, 5);
    await expect(cache.read("/a")).resolves.toEqual({ value: 1, savedAt: 5 });
  });
});
