const HEADER_SELECTOR = "#biliMainHeader,#bili-header-container,.bili-header,.international-header,.mini-header,header";
const COVER_MEDIA_SELECTOR = "img,video,canvas,picture";

export interface FolderPageRoute {
  mid: string;
  folderId: string | null;
}

let staleLinks = new WeakMap<HTMLAnchorElement, string>();

/**
 * Marks currently rendered video links with their current href when switching
 * between two distinct explicit folder IDs (`?fid=30` -> `?fid=20`), so leftover
 * cards are ignored until Vue either replaces the node or updates its `href`.
 */
export function markCurrentFolderCardsStale(): void {
  const next = new WeakMap<HTMLAnchorElement, string>();
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/video/BV"]')) {
    if (link.closest(HEADER_SELECTOR)) continue;
    next.set(link, link.href);
  }
  staleLinks = next;
}

export function clearStaleFolderCards(): void {
  staleLinks = new WeakMap<HTMLAnchorElement, string>();
}

function activeSidebarFolderId(): string | null {
  const candidates = document.querySelectorAll<HTMLAnchorElement>(
    '.fav-item.cur a[href*="fid="], .fav-list-container .active a[href*="fid="], .fav-sidenav .is-active a[href*="fid="], [class*="active"] > a[href*="fid="]',
  );
  for (const link of candidates) {
    if (link.closest(HEADER_SELECTOR)) continue;
    try {
      const url = new URL(link.href, location.href);
      const ftype = url.searchParams.get("ftype");
      if (ftype && ftype !== "create") continue;
      const fid = url.searchParams.get("fid");
      if (fid && /^[1-9]\d*$/.test(fid)) return fid;
    } catch {
      /* Ignore malformed links. */
    }
  }
  return null;
}

export function activeSidebarFolderTitle(folderId: string): string | null {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="fid="]')) {
    if (link.closest(HEADER_SELECTOR)) continue;
    try {
      const url = new URL(link.href, location.href);
      if (url.searchParams.get("fid") === folderId) {
        const text = link.textContent?.trim();
        if (text) return text;
      }
    } catch {
      /* Ignore malformed links. */
    }
  }
  return null;
}

/**
 * Matches a user's created favorites folder page on space.bilibili.com:
 * - `/<mid>/favlist` (default created folder before/without `?fid=`)
 * - `/<mid>/favlist?fid=<id>` or `/<mid>/favlist?fid=<id>&ftype=create`
 * Excludes subscribed collections (`ftype=collect`) and invalid `fid` values.
 */
export function folderPage(url = new URL(location.href)): FolderPageRoute | null {
  if (url.hostname !== "space.bilibili.com") return null;
  const ftype = url.searchParams.get("ftype");
  if (ftype !== null && ftype !== "" && ftype !== "create") return null;
  const mid = url.pathname.match(/^\/([1-9]\d*)\/favlist\/?$/)?.[1];
  if (!mid) return null;
  const fid = url.searchParams.get("fid");
  if (fid === null || fid === "") {
    return { mid, folderId: activeSidebarFolderId() };
  }
  return /^[1-9]\d*$/.test(fid) ? { mid, folderId: fid } : null;
}

/**
 * Positive evidence that `bvid` is displayed as a video card inside the
 * currently viewed created folder of `mid`.
 * Never matches header popovers, title-only links, or leftover cards from a previous route.
 */
export function listedInFolder(bvid: string, mid: string, folderId?: string | null): boolean {
  const page = folderPage();
  if (!page || page.mid !== mid) return false;
  if (folderId && page.folderId && page.folderId !== folderId) return false;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/video/BV"]')) {
    if (link.closest(HEADER_SELECTOR)) continue;
    if (staleLinks.get(link) === link.href) continue;
    if (!link.matches(".bili-cover-card") && !link.querySelector(COVER_MEDIA_SELECTOR)) continue;
    try {
      const url = new URL(link.href, location.href);
      if (/(?:^|\.)bilibili\.com$/.test(url.hostname) && url.pathname.match(/^\/video\/(BV\w+)(?:\/|$)/)?.[1] === bvid) {
        return true;
      }
    } catch {
      /* Ignore non-video links. */
    }
  }
  return false;
}
