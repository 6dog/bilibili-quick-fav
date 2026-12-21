// Runs at document_start in MAIN world on https://space.bilibili.com/*.
// Accelerates native favlist boot by:
// 1. Synchronously restoring `?fid=<firstFid>&ftype=create` before Space Vue boots
//    so Bilibili skips the `media_id=0` + router redirect round-trip.
// 2. Starting parallel API fetches and first-screen cover image preloads as soon as
//    the real Bilibili <head> begins parsing, while the Space JS bundle downloads.

(() => {
  if (location.hostname !== "space.bilibili.com") return;
  const initialUrl = new URL(location.href);
  const mid = initialUrl.pathname.match(/^\/([1-9]\d*)\/favlist\/?$/)?.[1];
  if (!mid) return;
  const ftype = initialUrl.searchParams.get("ftype");
  if (ftype !== null && ftype !== "" && ftype !== "create") return;
  for (const key of initialUrl.searchParams.keys()) {
    if (!["fid", "ftype", "spm_id_from", "spm_id"].includes(key)) return;
  }

  const STORAGE_KEY = `qfav.firstFid.${mid}`;
  let fid = initialUrl.searchParams.get("fid");
  if (fid !== null && fid !== "" && !/^[1-9]\d*$/.test(fid)) return;
  if (!fid) {
    try {
      const cached = localStorage.getItem(STORAGE_KEY);
      if (cached && /^[1-9]\d*$/.test(cached)) {
        initialUrl.searchParams.set("fid", cached);
        initialUrl.searchParams.set("ftype", "create");
        history.replaceState(history.state, "", initialUrl.pathname + initialUrl.search + initialUrl.hash);
        fid = cached;
      }
    } catch {
      /* Ignore blocked storage. */
    }
  }

  const origFetch = window.fetch.bind(window);
  const bootDeadline = Date.now() + 6_500;
  const preloadedImages: HTMLImageElement[] = [];
  const cache = new Map<string, Promise<string | null>>();
  let started = false;
  let activeFid = fid;

  function preconnect(href: string, crossOrigin = false): void {
    if (!document.head) return;
    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = href;
    if (crossOrigin) link.crossOrigin = "use-credentials";
    document.head.appendChild(link);
  }

  function preloadCovers(medias: unknown): void {
    if (!Array.isArray(medias)) return;
    let count = 0;
    for (const item of medias) {
      if (count >= 12) break;
      const cover = (item as { cover?: unknown } | null)?.cover;
      if (typeof cover !== "string" || !/^https?:\/\/[\w.-]+\.hdslb\.com\/[\w./-]+$/.test(cover)) continue;
      const httpsCover = cover.replace(/^http:/, "https:");
      const img = new Image();
      img.decoding = "async";
      img.src = `${httpsCover}@672w_378h_1c.avif`;
      preloadedImages.push(img);
      count += 1;
    }
  }

  function primeJson(
    key: string,
    url: string,
    onData?: (data: Record<string, unknown>) => void,
  ): Promise<string | null> {
    const existing = cache.get(key);
    if (existing) return existing;
    const promise = origFetch(url, { credentials: "include" })
      .then(async (response) => {
        if (!response.ok) return null;
        const text = await response.text();
        const parsed = JSON.parse(text) as { code?: unknown; data?: Record<string, unknown> };
        if (parsed?.code !== 0 || !parsed.data) return null;
        onData?.(parsed.data);
        return text;
      })
      .catch(() => null);
    cache.set(key, promise);
    return promise;
  }

  function primeResourceList(targetFid: string): void {
    const key = `resource:${targetFid}`;
    void primeJson(
      key,
      `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${targetFid}&pn=1&ps=40&keyword=&order=mtime&type=0&tid=0&platform=web`,
      (data) => preloadCovers(data.medias),
    );
  }

  function matchKey(input: RequestInfo | URL, init?: RequestInit): string | null {
    if (Date.now() > bootDeadline) return null;
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(rawUrl, location.href);
    } catch {
      return null;
    }
    if (url.hostname !== "api.bilibili.com") return null;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET") {
      if (url.pathname.includes("/fav/")) cache.clear();
      return null;
    }
    const p = url.searchParams;
    switch (url.pathname) {
      case "/x/space/fav/nav":
        return p.get("mid") === mid ? `nav:${mid}` : null;
      case "/x/v3/fav/folder/collected/list":
        return p.get("up_mid") === mid && (p.get("pn") || "1") === "1" && (p.get("ps") || "50") === "50"
          ? `collected:${mid}`
          : null;
      case "/x/v3/fav/folder/season/show":
        return "season";
      case "/x/v3/fav/folder/created/list-all":
        return p.get("up_mid") === mid && !p.has("rid") ? `created:${mid}` : null;
      case "/x/v3/fav/resource/list": {
        const mediaId = p.get("media_id");
        if (!mediaId || mediaId !== activeFid) return null;
        if ((p.get("pn") || "1") !== "1" || (p.get("ps") || "40") !== "40") return null;
        if (p.get("keyword")) return null;
        if ((p.get("order") || "mtime") !== "mtime") return null;
        if ((p.get("type") || "0") !== "0" || (p.get("tid") || "0") !== "0") return null;
        return `resource:${mediaId}`;
      }
      default:
        return null;
    }
  }

  const patchedFetch: typeof window.fetch = async (input, init) => {
    if (!cache.size) return origFetch(input, init);
    const key = matchKey(input, init);
    const entry = key ? cache.get(key) : undefined;
    if (!entry) return origFetch(input, init);
    const text = await entry;
    if (text === null) {
      cache.delete(key!);
      return origFetch(input, init);
    }
    return new Response(text, {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  };
  window.fetch = patchedFetch;

  function beginPrefetch(): void {
    if (started) return;
    started = true;
    preconnect("https://api.bilibili.com", true);
    preconnect("https://i0.hdslb.com");
    preconnect("https://i1.hdslb.com");
    preconnect("https://i2.hdslb.com");

    window.setTimeout(() => {
      cache.clear();
      preloadedImages.length = 0;
      if (window.fetch === patchedFetch) window.fetch = origFetch;
    }, 6_500);

    void primeJson(`nav:${mid}`, `https://api.bilibili.com/x/space/fav/nav?mid=${mid}`);
    void primeJson(
      `collected:${mid}`,
      `https://api.bilibili.com/x/v3/fav/folder/collected/list?pn=1&ps=50&up_mid=${mid}&platform=web`,
    );
    void primeJson("season", "https://api.bilibili.com/x/v3/fav/folder/season/show");
    void primeJson(
      `created:${mid}`,
      `https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${mid}`,
      (data) => {
        const list = Array.isArray(data.list) ? data.list : [];
        const firstId = String((list[0] as { id?: unknown } | undefined)?.id ?? "");
        if (!/^[1-9]\d*$/.test(firstId)) return;
        try {
          localStorage.setItem(STORAGE_KEY, firstId);
        } catch {
          /* Ignore blocked storage. */
        }
        if (!activeFid) {
          activeFid = firstId;
          const current = new URL(location.href);
          if (current.pathname === initialUrl.pathname && !current.searchParams.get("fid")) {
            current.searchParams.set("fid", firstId);
            current.searchParams.set("ftype", "create");
            history.replaceState(history.state, "", current.pathname + current.search + current.hash);
          }
          primeResourceList(firstId);
        }
      },
    );
    if (activeFid) primeResourceList(activeFid);
  }

  function hasRealBiliAssets(): boolean {
    return Boolean(
      document.head?.querySelector('script[src*="hdslb.com"],link[href*="hdslb.com"]'),
    );
  }

  if (hasRealBiliAssets()) {
    beginPrefetch();
    return;
  }

  const observer = new MutationObserver(() => {
    if (hasRealBiliAssets()) {
      observer.disconnect();
      beginPrefetch();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => observer.disconnect(), { once: true });
})();
