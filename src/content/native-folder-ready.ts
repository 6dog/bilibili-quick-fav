const HEADER_SELECTOR = "#biliMainHeader,#bili-header-container,.bili-header,.international-header,.mini-header,header";

/** Native folder content must get a paint before cover measurement / prefetch. */
export function isNativeFolderPage(url = new URL(location.href)): boolean {
  return url.hostname === "space.bilibili.com" && /^\/\d+\/favlist\/?$/.test(url.pathname);
}

export function firstNativeFolderCover(): HTMLAnchorElement | null {
  const direct = document.querySelector<HTMLAnchorElement>(
    '.bili-video-card a[href*="/video/BV"],.fav-video-list a[href*="/video/BV"]',
  );
  if (direct && !direct.closest(HEADER_SELECTOR)) return direct;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/video/BV"]')) {
    if (link.closest(HEADER_SELECTOR)) continue;
    if (link.querySelector("img,video,canvas,picture")) return link;
  }
  return null;
}

export function waitForNativeFolderPaint(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (!isNativeFolderPage()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let checkFrame = 0;
    let paintFrame = 0;
    let done = false;
    const finish = (ready: boolean) => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(fallback);
      cancelAnimationFrame(checkFrame);
      cancelAnimationFrame(paintFrame);
      signal.removeEventListener("abort", abort);
      resolve(ready);
    };
    const painted = () => {
      if (paintFrame || done) return;
      // Two frames: the native insertion is painted before extension layout reads.
      paintFrame = requestAnimationFrame(() => {
        paintFrame = requestAnimationFrame(() => finish(!signal.aborted));
      });
    };
    const check = () => {
      checkFrame = 0;
      if (signal.aborted || !isNativeFolderPage()) {
        finish(false);
        return;
      }
      if (firstNativeFolderCover()) painted();
    };
    const observer = new MutationObserver(() => {
      if (!checkFrame && !paintFrame) checkFrame = requestAnimationFrame(check);
    });
    const abort = () => finish(false);
    // Empty/unsupported native layouts recover quickly without blocking controls.
    const fallback = window.setTimeout(painted, 2000);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    signal.addEventListener("abort", abort, { once: true });
    check();
  });
}
