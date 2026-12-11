import { describe, expect, it } from "vitest";
import { ViewerCache, VIEWER_CACHE_TTL_MS } from "../src/shared/viewer-cache";

describe("ephemeral display viewer cache", () => {
  it("expires after 15 seconds and starts empty after a worker restart", () => {
    let now = 10_000;
    const cache = new ViewerCache(() => now);
    expect(cache.read()).toBeNull();
    cache.remember("10");
    expect(cache.read()).toBe("10");
    now += VIEWER_CACHE_TTL_MS - 1;
    expect(cache.read()).toBe("10");
    now += 1;
    expect(cache.read()).toBeNull();
    expect(new ViewerCache(() => now).read()).toBeNull();
  });

  it("updates when a fresh identity is confirmed and rejects malformed values", () => {
    const cache = new ViewerCache();
    cache.remember("10"); cache.remember("11");
    for (const value of [0, null, "0", "-1", "bad", "1".repeat(21)]) cache.remember(value);
    expect(cache.read()).toBe("11");
  });
});
