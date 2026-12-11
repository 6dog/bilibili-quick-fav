import { beforeEach, describe, expect, it } from "vitest";
import { extractBvid, findVideoCoverSurface } from "../src/content/covers";

function rect(width: number, height: number): DOMRect {
  return { x: 0, y: 0, top: 0, right: width, bottom: height, left: 0, width, height, toJSON: () => ({}) };
}

describe("cover discovery", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("selects the largest real media surface instead of a tiny icon", () => {
    const link = document.createElement("a");
    link.href = "https://www.bilibili.com/video/BV1abc123/";
    const wrapper = document.createElement("span");
    const icon = document.createElement("img");
    const cover = document.createElement("img");
    icon.getBoundingClientRect = () => rect(16, 16);
    cover.getBoundingClientRect = () => rect(320, 180);
    wrapper.getBoundingClientRect = () => rect(320, 180);
    wrapper.append(icon, cover);
    link.appendChild(wrapper);
    document.body.appendChild(link);
    expect(extractBvid(link)).toBe("BV1abc123");
    expect(findVideoCoverSurface(link)).toBe(wrapper);
  });

  it("does not bind title-only links or header links", () => {
    const title = document.createElement("a");
    title.href = "https://www.bilibili.com/video/BV1abc123/";
    title.textContent = "title";
    document.body.appendChild(title);
    expect(findVideoCoverSurface(title)).toBeNull();

    const header = document.createElement("header");
    const link = document.createElement("a");
    link.href = title.href;
    const image = document.createElement("img");
    image.getBoundingClientRect = () => rect(320, 180);
    link.appendChild(image);
    header.appendChild(link);
    document.body.appendChild(header);
    expect(findVideoCoverSurface(link)).toBeNull();
  });
});

describe("cover request volume", () => {
  it("does not preload visible covers and ignores brief fly-overs", async () => {
    const { vi } = await import("vitest");
    const { CoverController } = await import("../src/content/covers");
    const { OverlayUi } = await import("../src/content/overlay");
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    // jsdom has no PointerEvent; keyboard focus should follow the same hover path.
    vi.stubGlobal("PointerEvent", class extends MouseEvent {});
    const load = vi.fn(async () => undefined);
    const service = {
      load, snapshot: () => ({ status: "unknown", active: false, configured: false, folderTitle: null }),
      subscribe: (_bvid: string, _fn: unknown) => () => {}, toggle: vi.fn(),
    } as unknown as import("../src/content/favorites").FavoriteService;
    document.body.innerHTML = "";
    for (let i = 0; i < 50; i += 1) {
      const link = document.createElement("a"); link.href = `https://www.bilibili.com/video/BV${i}/`;
      const image = document.createElement("img"); image.getBoundingClientRect = () => rect(320, 180);
      link.getBoundingClientRect = () => rect(320, 180); link.append(image); document.body.append(link);
    }
    const ui = new OverlayUi();
    const covers = new CoverController(service, ui);
    try {
      covers.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(load).not.toHaveBeenCalled();
      const links = document.querySelectorAll("a");
      for (const link of links) {
        link.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(30);
      }
      covers.clearActive();
      await vi.advanceTimersByTimeAsync(400);
      expect(load).not.toHaveBeenCalled();
      links[0]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(100);
      expect(load).toHaveBeenCalledTimes(1);
      // An explicit click retries the direct action, without a separate state load.
      const toggle = vi.spyOn(service, "toggle");
      vi.spyOn(service, "snapshot").mockReturnValue({ confirmedActive: null, desiredActive: null, revision: 0, status: "error", active: false, configured: true, folderTitle: "快捷", message: "读取失败" });
      covers.clearActive();
      links[1]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      ui.coverButton.click();
      expect(load).toHaveBeenCalledTimes(1);
      expect(toggle).toHaveBeenLastCalledWith("BV1", true);
      // A real click during a state read must retain the user's remove intent.
      vi.mocked(service.snapshot).mockReturnValue({ confirmedActive: null, desiredActive: null, revision: 0, status: "loading", active: true, configured: true, folderTitle: "快捷" });
      covers.clearActive();
      links[2]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      ui.coverButton.click();
      expect(toggle).toHaveBeenCalledWith("BV2", false);
      vi.mocked(service.snapshot).mockReturnValue({ confirmedActive: null, desiredActive: null, revision: 0, status: "mutating", active: false, configured: true, folderTitle: "快捷" });
      ui.coverButton.click();
      expect(toggle).toHaveBeenLastCalledWith("BV2", true);
    } finally { covers.destroy(); ui.destroy(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});
