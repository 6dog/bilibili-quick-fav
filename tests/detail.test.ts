import { afterEach, describe, expect, it, vi } from "vitest";
import { computeDetailPlacement, DetailController } from "../src/content/detail";
import type { FavoriteService } from "../src/content/favorites";
import { OverlayUi } from "../src/content/overlay";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  history.replaceState({}, "", "/");
});

const player = { top: 100, right: 900, bottom: 600, left: 100, width: 800, height: 500 };
const anchor = { top: 620, right: 500, bottom: 660, left: 200, width: 300, height: 40 };

describe("computeDetailPlacement", () => {
  it("places a confirmed button next to a toolbar below the player", () => {
    expect(computeDetailPlacement(anchor, player, { width: 1200, height: 900 }, false, true)).toEqual({
      visible: true,
      x: 508,
      y: 620,
    });
  });

  it("fails closed for unknown state, fullscreen, overlap, or viewport clipping", () => {
    expect(computeDetailPlacement(anchor, player, { width: 1200, height: 900 }, false, false).visible).toBe(false);
    expect(computeDetailPlacement(anchor, player, { width: 1200, height: 900 }, true, true).visible).toBe(false);
    expect(computeDetailPlacement({ ...anchor, top: 550, bottom: 590 }, player, { width: 1200, height: 900 }, false, true).visible).toBe(false);
    expect(computeDetailPlacement(anchor, player, { width: 520, height: 900 }, false, true).visible).toBe(false);
  });

  it("does not observe document.body outside video detail routes", () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal("MutationObserver", class { observe = observe; disconnect = disconnect; });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    history.replaceState({}, "", "/10/favlist");
    const ui = new OverlayUi();
    const service = { subscribe: () => () => {}, load: vi.fn(), toggle: vi.fn() } as unknown as FavoriteService;
    const detail = new DetailController(service, ui);
    try {
      detail.start();
      expect(observe).not.toHaveBeenCalled();
      history.replaceState({}, "", "/video/BV1abc123/");
      detail.resetRoute();
      expect(observe).toHaveBeenCalledTimes(1);
    } finally {
      detail.destroy();
      ui.destroy();
    }
  });
});
