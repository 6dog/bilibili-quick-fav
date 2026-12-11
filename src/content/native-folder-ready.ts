/** Native folder content must get a paint before cover measurement / prefetch. */
export function isNativeFolderPage(url = new URL(location.href)): boolean {
  return url.hostname === "space.bilibili.com" && /^\/\d+\/favlist\/?$/.test(url.pathname);
}
export function firstNativeFolderCover(): HTMLAnchorElement | null {
  return document.querySelector<HTMLAnchorElement>(
    '.bili-video-card a[href*="/video/BV"],.fav-video-list a[href*="/video/BV"]',
  );
}
export function waitForNativeFolderPaint(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (!isNativeFolderPage()) return Promise.resolve(true);
  return new Promise(resolve => {
    let checkFrame = 0, paintFrame = 0, done = false;
    const finish = (ready: boolean) => {
      if (done) return;
      done = true; observer.disconnect(); clearTimeout(fallback);
      cancelAnimationFrame(checkFrame); cancelAnimationFrame(paintFrame);
      signal.removeEventListener("abort", abort); resolve(ready);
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
      if (signal.aborted) { finish(false); return; }
      if (!isNativeFolderPage()) { finish(false); return; }
      const card = firstNativeFolderCover();
      if (card) painted();
    };
    const observer = new MutationObserver(() => {
      if (!checkFrame && !paintFrame) checkFrame = requestAnimationFrame(check);
    });
    const abort = () => finish(false);
    // Empty/unsupported native layouts must not permanently disable the extension.
    const fallback = window.setTimeout(painted, 8000);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    signal.addEventListener("abort", abort, { once: true }); check();
  });
}
