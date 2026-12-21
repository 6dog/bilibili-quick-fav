const FIRST_FID_PREFIX = "qfav.first-fid.v1.";
const PRECONNECT_ORIGINS = [
  { href: "https://space.bilibili.com", crossOrigin: false },
  { href: "https://api.bilibili.com", crossOrigin: true },
  { href: "https://s1.hdslb.com", crossOrigin: false },
  { href: "https://i0.hdslb.com", crossOrigin: false },
];

let preconnected = false;

function warmSpaceConnections(): void {
  if (preconnected || !document.head) return;
  preconnected = true;
  for (const item of PRECONNECT_ORIGINS) {
    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = item.href;
    if (item.crossOrigin) link.crossOrigin = "use-credentials";
    document.head.appendChild(link);
  }
}

export async function rememberFirstFolderId(mid: string, folderId: string): Promise<void> {
  if (!/^[1-9]\d*$/.test(mid) || !/^[1-9]\d*$/.test(folderId)) return;
  if (location.hostname === "space.bilibili.com") {
    try {
      localStorage.setItem(`qfav.firstFid.${mid}`, folderId);
    } catch {
      /* Ignore blocked storage. */
    }
  }
  try {
    await chrome.storage?.local?.set({ [`${FIRST_FID_PREFIX}${mid}`]: folderId });
  } catch {
    /* Optional cross-subdomain acceleration cache. */
  }
}

async function readFirstFolderId(mid: string): Promise<string | null> {
  try {
    const key = `${FIRST_FID_PREFIX}${mid}`;
    const stored = await chrome.storage?.local?.get(key);
    const value = stored?.[key];
    return typeof value === "string" && /^[1-9]\d*$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Upgrades bare `https://space.bilibili.com/<viewerMid>/favlist` header/entry links
 * to include `?fid=<firstFid>&ftype=create` and warms connections on hover/focus,
 * avoiding Bilibili's ~1.2s default-folder redirect delay in new tabs.
 */
export function startFavlistLinkBooster(
  resolveTarget: () => { mid: string; firstFolderId: string | null } | null,
): () => void {
  const cachedByMid = new Map<string, string>();

  const syncFromStorage = (mid: string) => {
    if (cachedByMid.has(mid)) return;
    void readFirstFolderId(mid).then((fid) => {
      if (fid && !cachedByMid.has(mid)) cachedByMid.set(mid, fid);
    });
  };

  const maybeUpgradeLink = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return;
    const link = target.closest<HTMLAnchorElement>('a[href*="/favlist"]');
    if (!link) return;
    let url: URL;
    try {
      url = new URL(link.href, location.href);
    } catch {
      return;
    }
    if (url.hostname !== "space.bilibili.com") return;
    const mid = url.pathname.match(/^\/([1-9]\d*)\/favlist\/?$/)?.[1];
    if (!mid) return;
    warmSpaceConnections();
    if (url.searchParams.has("fid")) return;
    const ftype = url.searchParams.get("ftype");
    if (ftype && ftype !== "create") return;

    const current = resolveTarget();
    if (current?.mid === mid && current.firstFolderId) {
      cachedByMid.set(mid, current.firstFolderId);
    } else {
      syncFromStorage(mid);
    }
    const fid = cachedByMid.get(mid);
    if (!fid) return;
    url.searchParams.set("fid", fid);
    url.searchParams.set("ftype", "create");
    link.href = url.href;
  };

  document.addEventListener("pointerover", (e) => maybeUpgradeLink(e.target), { capture: true, passive: true });
  document.addEventListener("focusin", (e) => maybeUpgradeLink(e.target), true);
  document.addEventListener("pointerdown", (e) => maybeUpgradeLink(e.target), { capture: true, passive: true });

  return () => {
    /* Listeners are lightweight and live for the document lifetime. */
  };
}
