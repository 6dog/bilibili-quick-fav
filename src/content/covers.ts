import type { FavoriteSnapshot, RectLike } from "../shared/types";
import { FavoriteService } from "./favorites";
import { OverlayUi } from "./overlay";
import { isNativeFolderPage, waitForNativeFolderPaint } from "./native-folder-ready";

const VIDEO_LINK_SELECTOR = 'a[href*="/video/BV"]';
const MEDIA_SELECTOR = "img,video,canvas";
const HEADER_SELECTOR = "#biliMainHeader,#bili-header-container,.bili-header,.international-header,.mini-header,header";

export interface CoverRecord {
  link: HTMLAnchorElement;
  surface: Element;
  bvid: string;
}

function rectArea(rect: DOMRect): number {
  return Math.max(0, rect.width) * Math.max(0, rect.height);
}

export function extractBvid(link: HTMLAnchorElement): string | null {
  return link.href.match(/\/(BV[\w]+)/)?.[1] ?? null;
}

export function findVideoCoverSurface(link: HTMLAnchorElement): Element | null {
  if (link.closest(HEADER_SELECTOR)) return null;
  const mediaElements = link.querySelectorAll(MEDIA_SELECTOR);
  if (mediaElements.length === 0) return null;
  const media = mediaElements.length === 1
    ? { element: mediaElements[0]!, rect: mediaElements[0]!.getBoundingClientRect() }
    : [...mediaElements]
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .sort((a, b) => rectArea(b.rect) - rectArea(a.rect))[0];
  if (!media) return null;
  if (media.rect.width < 32 || media.rect.height < 18) return null;
  let surface: Element = media.element;
  const mediaArea = rectArea(media.rect);
  for (let candidate = media.element.parentElement; candidate && link.contains(candidate); candidate = candidate.parentElement) {
    const rect = candidate.getBoundingClientRect();
    const area = rectArea(rect);
    if (
      rect.width >= media.rect.width * 0.9 &&
      rect.height >= media.rect.height * 0.9 &&
      area <= mediaArea * 1.2
    ) {
      surface = candidate;
    }
    if (candidate === link) break;
  }
  return surface.closest(HEADER_SELECTOR) ? null : surface;
}

function usableRect(rect: DOMRect): rect is DOMRect & RectLike {
  return rect.width >= 64 && rect.height >= 36 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
}

export class CoverController {
  readonly #records = new Map<Element, CoverRecord>();
  readonly #linkRecords = new Map<HTMLAnchorElement, CoverRecord>();
  readonly #observer: MutationObserver;
  readonly #activeResize: ResizeObserver;
  readonly #intersection: IntersectionObserver | null;
  readonly #visible = new Set<CoverRecord>();
  readonly #preparedUntil = new Map<string, number>();
  #prefetchTimer: number | null = null;
  #prefetchRunning = false;
  #prefetchAgain = false;
  #prefetchGeneration = 0;
  #destroyed = false;
  #active: CoverRecord | null = null;
  #unsubscribe: (() => void) | null = null;
  #scanScheduled = false;
  #scanFrame: number | null = null;
  readonly #pendingRoots = new Set<Element>();
  readonly #pendingLinks = new Set<HTMLAnchorElement>();
  #scanGeneration = new AbortController();
  #ready: Promise<boolean> = Promise.resolve(false);
  #scanningReady = false;
  #hoverTimer: number | null = null;

  constructor(
    readonly service: FavoriteService,
    readonly ui: OverlayUi,
  ) {
    this.#observer = new MutationObserver((records) => this.handleMutations(records));
    this.#activeResize = new ResizeObserver(() => this.positionActive());
    this.#intersection = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
      for (const entry of entries) {
        const record = this.#records.get(entry.target);
        if (!record) continue;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.25) this.#visible.add(record);
        else this.#visible.delete(record);
      }
      this.schedulePrefetch();
    }, { rootMargin: "0px", threshold: [0, 0.25] });
  }

  start(nativePaintReady = false): void {
    this.beginScanning(nativePaintReady);
    document.addEventListener("pointermove", this.onPointerMove, { capture: true, passive: true });
    document.addEventListener("focusin", this.onFocusIn, true);
    document.addEventListener("load", this.onMediaLoad, true);
    window.addEventListener("scroll", this.onViewportScroll, { capture: true, passive: true });
    window.addEventListener("blur", this.clearActive);
    document.documentElement.addEventListener("pointerleave", this.clearActive, { passive: true });
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  whenReady(): Promise<boolean> { return this.#ready; }

  private connectScanner(): void {
    this.#scanningReady = true;
    this.ui.host.dataset.coverPhase = "ready";
    this.scan(document);
    this.#observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "src"] });
  }

  private beginScanning(nativePaintReady = false): void {
    this.#scanGeneration.abort(); this.#scanGeneration = new AbortController();
    this.#observer.disconnect(); this.#scanningReady = false;
    this.#pendingRoots.clear(); this.#pendingLinks.clear();
    if (this.#scanFrame !== null) cancelAnimationFrame(this.#scanFrame);
    this.#scanFrame = null;
    if (nativePaintReady || !isNativeFolderPage()) {
      this.connectScanner(); this.#ready = Promise.resolve(true); return;
    }
    this.ui.host.dataset.coverPhase = "waiting-native-list";
    const signal = this.#scanGeneration.signal;
    this.#ready = waitForNativeFolderPaint(signal).then(ready => {
      if (!ready || signal.aborted || this.#destroyed) return false;
      this.connectScanner(); return true;
    });
  }

  private scan(root: ParentNode): void {
    const links: HTMLAnchorElement[] = [];
    if (root instanceof HTMLAnchorElement && root.matches(VIDEO_LINK_SELECTOR)) links.push(root);
    links.push(...root.querySelectorAll<HTMLAnchorElement>(VIDEO_LINK_SELECTOR));
    for (const link of links) this.register(link);
    this.purgeDisconnected();
  }

  private register(link: HTMLAnchorElement): void {
    const bvid = extractBvid(link);
    const previous = this.#linkRecords.get(link);
    if (!bvid) {
      if (previous) this.remove(previous);
      return;
    }
    if (previous && previous.bvid === bvid && previous.surface.isConnected && link.contains(previous.surface)) return;
    const surface = findVideoCoverSurface(link);
    if (!surface) {
      if (previous) this.remove(previous);
      return;
    }
    if (previous?.bvid === bvid && previous.surface === surface) return;
    let restoreActive = previous === this.#active;
    if (previous) this.remove(previous);
    const displaced = this.#records.get(surface);
    if (displaced) {
      restoreActive ||= displaced === this.#active;
      this.remove(displaced);
    }
    const record = { link, surface, bvid };
    this.#linkRecords.set(link, record);
    this.#records.set(surface, record);
    this.#intersection?.observe(surface);
    if (restoreActive) {
      requestAnimationFrame(() => {
        if (!this.#active && this.#linkRecords.get(link) === record) this.activate(record);
      });
    }
  }

  private remove(record: CoverRecord): void {
    if (this.#active === record) this.clearActive();
    this.#intersection?.unobserve(record.surface);
    this.#visible.delete(record);
    this.#records.delete(record.surface);
    this.#linkRecords.delete(record.link);
  }

  private purgeDisconnected(): void {
    for (const record of this.#records.values()) {
      if (!record.link.isConnected || !record.surface.isConnected) this.remove(record);
    }
  }

  private handleMutations(records: MutationRecord[]): void {
    for (const mutation of records) {
      if (mutation.type === "attributes") {
        const target = mutation.target;
        const link = target instanceof HTMLAnchorElement ? target : target instanceof Element ? target.closest(VIDEO_LINK_SELECTOR) : null;
        if (link instanceof HTMLAnchorElement) this.#pendingLinks.add(link);
      }
      for (const node of mutation.addedNodes) if (node instanceof Element) this.#pendingRoots.add(node);
    }
    this.scheduleScanFrame();
  }

  private scheduleScanFrame(): void {
    if (this.#scanFrame !== null) return;
    this.#scanFrame = requestAnimationFrame(() => {
      this.#scanFrame = null;
      if (!this.#scanningReady || this.#destroyed) return;
      const links = new Set(this.#pendingLinks);
      const roots = new Set([...this.#pendingRoots].filter(root => root.isConnected));
      this.#pendingLinks.clear(); this.#pendingRoots.clear();
      // Merge nested insertions and measure each affected cover once per frame.
      for (const root of roots) {
        let parent = root.parentElement;
        while (parent && !roots.has(parent)) parent = parent.parentElement;
        if (parent) continue;
        const owner = root.closest(VIDEO_LINK_SELECTOR);
        if (owner instanceof HTMLAnchorElement) links.add(owner);
        for (const link of root.querySelectorAll<HTMLAnchorElement>(VIDEO_LINK_SELECTOR)) links.add(link);
      }
      for (const link of links) if (link.isConnected) this.register(link);
      this.schedulePurge();
    });
  }

  private schedulePurge(): void {
    if (this.#scanScheduled) return;
    this.#scanScheduled = true;
    requestAnimationFrame(() => {
      this.#scanScheduled = false;
      this.purgeDisconnected();
    });
  }

  private recordFromEvent(event: Event): CoverRecord | null {
    if (!this.#scanningReady) return null;
    const path = event.composedPath();
    if (this.#active && path.includes(this.ui.coverButton)) return this.#active;
    const pointer = event instanceof PointerEvent
      ? { x: event.clientX, y: event.clientY }
      : null;
    for (const node of path) {
      if (node instanceof Element) {
        // A loaded image can have been display:none at scan time. Discover just
        // the event's video link instead of observing every class/style change.
        if (node instanceof HTMLAnchorElement && node.matches(VIDEO_LINK_SELECTOR) && !this.#linkRecords.has(node)) this.register(node);
        const record = this.#records.get(node);
        if (record) return record;
        if (!pointer && node instanceof HTMLAnchorElement) {
          const linked = this.#linkRecords.get(node);
          if (linked) return linked;
        }
        if (pointer && node instanceof HTMLAnchorElement) {
          const linked = this.#linkRecords.get(node);
          if (linked) {
            const rect = linked.surface.getBoundingClientRect();
            if (
              pointer.x >= rect.left && pointer.x <= rect.right &&
              pointer.y >= rect.top && pointer.y <= rect.bottom
            ) return linked;
          }
        }
      }
    }
    return null;
  }

  readonly onPointerMove = (event: PointerEvent): void => {
    if (
      this.#active &&
      this.#active.surface.isConnected &&
      this.#active.link.isConnected &&
      extractBvid(this.#active.link) === this.#active.bvid &&
      event.target instanceof Node &&
      (event.target === this.ui.coverButton || this.ui.coverButton.contains(event.target) || this.#active.surface.contains(event.target))
    ) {
      return;
    }
    this.activate(this.recordFromEvent(event));
  };

  readonly onFocusIn = (event: FocusEvent): void => {
    this.activate(this.recordFromEvent(event));
  };

  readonly onMediaLoad = (event: Event): void => {
    if (!this.#scanningReady) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.matches(MEDIA_SELECTOR)) return;
    const link = target.closest(VIDEO_LINK_SELECTOR);
    if (!(link instanceof HTMLAnchorElement)) return;
    const previous = this.#linkRecords.get(link);
    if (previous && previous.bvid === extractBvid(link) && previous.surface.isConnected && link.contains(previous.surface)) return;
    this.#pendingLinks.add(link);
    this.scheduleScanFrame();
  };

  private activate(record: CoverRecord | null): void {
    if (!record || !record.surface.isConnected) {
      this.clearActive();
      return;
    }
    if (record === this.#active) return;
    this.clearActive();
    this.#active = record;
    this.#activeResize.observe(record.surface);
    this.#unsubscribe = this.service.subscribe(record.bvid, (snapshot) => {
      if (this.#active === record) this.ui.updateCover(snapshot);
    });
    const rect = record.surface.getBoundingClientRect();
    if (!usableRect(rect)) {
      this.clearActive();
      return;
    }
    this.ui.showCover(rect, this.service.snapshot(record.bvid), () => this.act(record));
    // Fly-over scrolling should not query the server for every cover.
    this.#hoverTimer = window.setTimeout(() => {
      this.#hoverTimer = null;
      if (this.#active === record) void this.service.load(record.bvid, "high");
    }, 65);
  }

  private schedulePrefetch(delay = 300): void {
    if (!this.#intersection || this.#destroyed || !this.#scanningReady) return;
    this.#prefetchGeneration += 1;
    if (this.#prefetchTimer !== null) window.clearTimeout(this.#prefetchTimer);
    this.#prefetchTimer = window.setTimeout(() => {
      this.#prefetchTimer = null;
      if (document.hidden) return;
      if (this.#prefetchRunning) { this.#prefetchAgain = true; return; }
      void this.prefetchVisible(this.#prefetchGeneration);
    }, delay);
  }

  private candidates(): CoverRecord[] {
    const unique = new Set<string>();
    const now = Date.now();
    const measured: Array<{ record: CoverRecord; rect: DOMRect }> = [];
    for (const record of this.#visible) {
      if (!record.surface.isConnected || (this.#preparedUntil.get(record.bvid) ?? 0) > now
        || this.service.snapshot(record.bvid).status === "mutating" || unique.has(record.bvid)) continue;
      const rect = record.surface.getBoundingClientRect();
      if (!usableRect(rect)) continue;
      unique.add(record.bvid);
      measured.push({ record, rect });
    }
    measured.sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
    return measured.map((item) => item.record);
  }

  private async prefetchVisible(generation: number): Promise<void> {
    this.#prefetchRunning = true;
    let continueBatch = true;
    try {
      // One passive read at a time, four covers per batch. Leave capacity for
      // explicit hover/detail reads and never put writes behind passive work.
      for (const record of this.candidates().slice(0,4)) {
        if (this.#destroyed || document.hidden || generation !== this.#prefetchGeneration) break;
        if (!this.#visible.has(record) || !record.surface.isConnected) continue;
        const state = await this.service.load(record.bvid, "normal");
        if (this.#destroyed || generation !== this.#prefetchGeneration) break;
        if (!state || state.status === "error" || !state.configured || state.confirmedActive === null) {
          this.#preparedUntil.set(record.bvid,Date.now()+5_000);
          continueBatch = false; break;
        }
        this.#preparedUntil.set(record.bvid, Math.max(Date.now()+5_000, (state.checkedAt ?? Date.now())+60_000));
      }
    } finally {
      this.#prefetchRunning = false;
      const again = this.#prefetchAgain; this.#prefetchAgain = false;
      if (!this.#destroyed && (again || continueBatch && generation === this.#prefetchGeneration && this.candidates().length)) this.schedulePrefetch(800);
    }
  }

  readonly onViewportScroll = (): void => { this.clearActive(); this.schedulePrefetch(); };

  private act(record: CoverRecord): void {
    if (this.#active !== record) return;
    const { link, surface, bvid } = record;
    // A virtual list can recycle a card before the next scan frame.
    if (!link.isConnected || !surface.isConnected || !link.matches(VIDEO_LINK_SELECTOR) || extractBvid(link) !== bvid) {
      this.clearActive();
      return;
    }
    const snapshot = this.service.snapshot(bvid);
    if (this.#hoverTimer !== null) window.clearTimeout(this.#hoverTimer);
    this.#hoverTimer = null;
    void this.service.toggle(bvid, !snapshot.active);
  }

  private positionActive(): void {
    if (!this.#active) return;
    const rect = this.#active.surface.getBoundingClientRect();
    if (!usableRect(rect)) {
      this.clearActive();
      return;
    }
    this.ui.showCover(rect, this.service.snapshot(this.#active.bvid), () => { if (this.#active) this.act(this.#active); });
  }

  readonly clearActive = (): void => {
    if (this.#hoverTimer !== null) {
      window.clearTimeout(this.#hoverTimer);
      this.#hoverTimer = null;
    }
    if (!this.#active && !this.#unsubscribe) return;
    if (this.#active) this.#activeResize.unobserve(this.#active.surface);
    this.#active = null;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.ui.hideCover();
  };

  readonly onVisibilityChange = (): void => {
    if (document.hidden) {
      this.clearActive(); this.#prefetchGeneration += 1;
      if (this.#prefetchTimer !== null) window.clearTimeout(this.#prefetchTimer);
      this.#prefetchTimer = null;
    } else this.schedulePrefetch();
  };

  resetPreparation(): void { this.#preparedUntil.clear(); this.schedulePrefetch(); }

  resetRoute(): void {
    this.#prefetchGeneration += 1; this.#preparedUntil.clear();
    this.clearActive();
    for (const record of [...this.#records.values()]) this.remove(record);
    this.beginScanning();
  }

  destroy(): void {
    this.#destroyed = true; this.#prefetchGeneration += 1;
    this.#scanGeneration.abort(); this.#scanningReady = false;
    if (this.#scanFrame !== null) cancelAnimationFrame(this.#scanFrame);
    this.#pendingRoots.clear(); this.#pendingLinks.clear();
    if (this.#prefetchTimer !== null) window.clearTimeout(this.#prefetchTimer);
    this.#intersection?.disconnect(); this.#visible.clear();
    this.clearActive();
    this.#observer.disconnect();
    this.#activeResize.disconnect();
    document.removeEventListener("pointermove", this.onPointerMove, true);
    document.removeEventListener("focusin", this.onFocusIn, true);
    document.removeEventListener("load", this.onMediaLoad, true);
    window.removeEventListener("scroll", this.onViewportScroll, true);
    window.removeEventListener("blur", this.clearActive);
    document.documentElement.removeEventListener("pointerleave", this.clearActive);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
  }
}
