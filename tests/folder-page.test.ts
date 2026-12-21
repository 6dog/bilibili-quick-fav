import { afterEach, describe, expect, it, vi } from "vitest";
import { clearStaleFolderCards, folderPage, listedInFolder, markCurrentFolderCardsStale } from "../src/content/folder-page";

afterEach(() => {
  clearStaleFolderCards();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function setup(url: string) {
  vi.stubGlobal("location", new URL(url));
  document.body.innerHTML =
    '<div class="items__item"><div class="bili-video-card"><a class="bili-cover-card" href="https://www.bilibili.com/video/BV1AuyxzuEnK/?spm_id=test"><img></a></div></div>';
}

describe("positive evidence from a displayed folder", () => {
  it("recognizes cards in any owned created folder URL, including default /favlist without fid", () => {
    setup("https://space.bilibili.com/10/favlist?fid=20&ftype=create");
    expect(folderPage()).toEqual({ mid: "10", folderId: "20" });
    expect(listedInFolder("BV1AuyxzuEnK", "10", "20")).toBe(true);
    expect(listedInFolder("BV1kQsp6AEch", "10", "20")).toBe(false);
    expect(listedInFolder("BV1AuyxzuEnK", "11", "20")).toBe(false);
    expect(listedInFolder("BV1AuyxzuEnK", "10", "30")).toBe(false);

    setup("https://space.bilibili.com/10/favlist?fid=30");
    expect(folderPage()).toEqual({ mid: "10", folderId: "30" });
    expect(listedInFolder("BV1AuyxzuEnK", "10", "30")).toBe(true);

    setup("https://space.bilibili.com/10/favlist");
    expect(folderPage()).toEqual({ mid: "10", folderId: null });
    expect(listedInFolder("BV1AuyxzuEnK", "10", null)).toBe(true);
  });

  it.each([
    "https://space.bilibili.com/10/favlist?fid=20&ftype=collect",
    "https://space.bilibili.com/10/favlist?fid=abc&ftype=create",
    "https://www.bilibili.com/video/BV1AuyxzuEnK/",
  ])("does not infer membership from non-created-folder surface %s", (url) => {
    setup(url);
    expect(listedInFolder("BV1AuyxzuEnK", "10", "20")).toBe(false);
  });

  it("does not use a recommendation or header link outside the folder cards", () => {
    setup("https://space.bilibili.com/10/favlist?fid=20&ftype=create");
    document.body.innerHTML = '<header><a href="https://www.bilibili.com/video/BV1AuyxzuEnK/"><img></a></header>';
    expect(listedInFolder("BV1AuyxzuEnK", "10", "20")).toBe(false);
  });

  it("ignores stale cards across SPA folder switches until new cards render", () => {
    setup("https://space.bilibili.com/10/favlist?fid=30&ftype=create");
    markCurrentFolderCardsStale();
    vi.stubGlobal("location", new URL("https://space.bilibili.com/10/favlist?fid=20&ftype=create"));
    expect(listedInFolder("BV1AuyxzuEnK", "10", "20")).toBe(false);

    document.body.innerHTML =
      '<div class="fav-video-list"><a href="https://www.bilibili.com/video/BV1kQsp6AEch/"><img></a></div>';
    expect(listedInFolder("BV1kQsp6AEch", "10", "20")).toBe(true);
  });
});
