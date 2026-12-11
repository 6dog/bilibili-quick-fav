import { afterEach, describe, expect, it, vi } from "vitest";
import { folderPage, listedInFolder } from "../src/content/folder-page";

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });
function setup(url: string) {
  vi.stubGlobal("location", new URL(url));
  document.body.innerHTML = '<div class="items__item"><div class="bili-video-card"><a class="bili-cover-card" href="https://www.bilibili.com/video/BV1AuyxzuEnK/?spm_id=test"><img></a></div></div>';
}

describe("positive evidence from a displayed folder", () => {
  it("recognizes a card only in the exact selected folder and account", () => {
    setup('https://space.bilibili.com/10/favlist?fid=20&ftype=create');
    expect(folderPage()).toEqual({ mid: "10", folderId: "20" });
    expect(listedInFolder("BV1AuyxzuEnK", "10", "20")).toBe(true);
    expect(listedInFolder("BV1kQsp6AEch", "10", "20")).toBe(false);
    expect(listedInFolder("BV1AuyxzuEnK", "11", "20")).toBe(false);
    expect(listedInFolder("BV1AuyxzuEnK", "10", "30")).toBe(false);
  });

  it.each([
    'https://space.bilibili.com/10/favlist?fid=20&ftype=collect',
    'https://space.bilibili.com/10/favlist?fid=20',
    'https://www.bilibili.com/video/BV1AuyxzuEnK/',
  ])("does not infer membership from another surface %s", (url) => {
    setup(url);
    expect(listedInFolder("BV1AuyxzuEnK", "10", "20")).toBe(false);
  });

  it("does not use a recommendation or header link outside the folder cards", () => {
    setup('https://space.bilibili.com/10/favlist?fid=20&ftype=create');
    document.body.innerHTML = '<header><a href="https://www.bilibili.com/video/BV1AuyxzuEnK/"><img></a></header>';
    expect(listedInFolder("BV1AuyxzuEnK", "10", "20")).toBe(false);
  });
});
