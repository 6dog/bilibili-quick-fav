export function folderPage(url = new URL(location.href)): { mid: string; folderId: string } | null {
  if (url.hostname !== "space.bilibili.com" || url.searchParams.get("ftype") !== "create") return null;
  const mid = url.pathname.match(/^\/(\d+)\/favlist\/?$/)?.[1];
  const folderId = url.searchParams.get("fid");
  return mid && folderId && /^[1-9]\d*$/.test(folderId) ? { mid, folderId } : null;
}

// A visible card in this exact owned folder is already positive evidence.
// Never infer a negative from an absent card, another folder or another account.
// Confirmed mutations take precedence over cards left behind in this document.
export function listedInFolder(bvid: string, mid: string, folderId: string): boolean {
  const page = folderPage();
  if (page?.mid !== mid || page.folderId !== folderId) return false;
  for (const link of document.querySelectorAll<HTMLAnchorElement>(".items__item .bili-video-card a.bili-cover-card[href]")) {
    try {
      const url = new URL(link.href);
      if (url.hostname === "www.bilibili.com" && url.pathname.match(/^\/video\/(BV\w+)\/?$/)?.[1] === bvid) return true;
    } catch { /* Ignore non-video links. */ }
  }
  return false;
}
