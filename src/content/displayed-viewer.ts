// Only the site's own navigation avatar identifies the displayed viewer.
// Author/profile/video links elsewhere on a page must never identify the viewer.
export function displayedViewerMid(): string | null {
  const avatars = document.querySelectorAll<HTMLAnchorElement>(
    '#biliMainHeader .header-avatar-wrap a.header-entry-avatar[href], .bili-header .header-avatar-wrap a.header-entry-avatar[href]',
  );
  const mids = new Set<string>();
  for (const avatar of avatars) {
    try {
      const url = new URL(avatar.href, location.href);
      const mid = url.pathname.match(/^\/([1-9]\d*)\/?$/)?.[1];
      if (url.protocol !== "https:" || url.hostname !== "space.bilibili.com" || !mid) return null;
      mids.add(mid);
    } catch { return null; }
  }
  return mids.size === 1 ? [...mids][0]! : null;
}

// Give the already-loading native header a short chance to supply its viewer.
// This does not initiate a request or alter the page. Missing data falls back to
// the normal account API. Direct clicks reuse this account identity.
export async function waitForDisplayedViewer(signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const immediate = displayedViewerMid();
  if (immediate) return immediate;
  return new Promise((resolve, reject) => {
    const finish = (mid: string | null, aborted = false) => {
      observer.disconnect();
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (aborted) reject(new DOMException("Aborted", "AbortError")); else resolve(mid);
    };
    const observer = new MutationObserver(() => {
      const mid = displayedViewerMid();
      if (mid) finish(mid);
    });
    const timer = setTimeout(() => finish(null), 500);
    const abort = () => finish(null, true);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "class"] });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}


export async function cachedViewerMid(): Promise<string | null> {
  try {
    const reply = await chrome.runtime.sendMessage({ type: "QFAV_DISPLAY_VIEWER", action: "read" });
    return typeof reply?.mid === "string" && /^[1-9]\d{0,19}$/.test(reply.mid) ? reply.mid : null;
  } catch { return null; }
}

export async function rememberViewerMid(mid: string): Promise<void> {
  try { await chrome.runtime.sendMessage({ type: "QFAV_DISPLAY_VIEWER", action: "remember", mid }); }
  catch { /* Optional memory cache; requests also work without the cache worker. */ }
}

// Watch native account UI only; unrelated card/comment changes do not rescan it.
export function observeDisplayedViewer(onChange: () => void): () => void {
  const header = "#biliMainHeader,.bili-header";
  let previous = displayedViewerMid();
  const observer = new MutationObserver((records) => {
    const relevant = records.some(record => {
      if (record.target instanceof Element && record.target.closest(header)) return true;
      return [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element
        && (node.matches(header) || !!node.querySelector(header)));
    });
    if (!relevant) return;
    const next = displayedViewerMid();
    if (next !== previous) { previous = next; onChange(); }
  });
  observer.observe(document.body, {childList:true,subtree:true,attributes:true,attributeFilter:["href"]});
  return () => observer.disconnect();
}
