import { afterEach, describe, expect, it, vi } from "vitest";
import { startFavlistLinkBooster } from "../src/content/favlist-links";

describe("favlist entry link booster", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  it("upgrades bare viewer favlist links with fid and ftype=create on hover without touching explicit folder links", () => {
    document.body.innerHTML = `
      <a id="bare" href="https://space.bilibili.com/10/favlist?spm_id_from=333.1007">收藏</a>
      <a id="explicit" href="https://space.bilibili.com/10/favlist?fid=99&ftype=create">指定夹</a>
      <a id="other" href="https://space.bilibili.com/22/favlist">他人</a>
    `;
    startFavlistLinkBooster(() => ({ mid: "10", firstFolderId: "20" }));

    const bare = document.querySelector<HTMLAnchorElement>("#bare")!;
    const explicit = document.querySelector<HTMLAnchorElement>("#explicit")!;
    const other = document.querySelector<HTMLAnchorElement>("#other")!;

    bare.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    explicit.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    other.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));

    const upgraded = new URL(bare.href);
    expect(upgraded.searchParams.get("fid")).toBe("20");
    expect(upgraded.searchParams.get("ftype")).toBe("create");
    expect(upgraded.searchParams.get("spm_id_from")).toBe("333.1007");
    expect(new URL(explicit.href).searchParams.get("fid")).toBe("99");
    expect(new URL(other.href).searchParams.has("fid")).toBe(false);
    expect(document.head.querySelectorAll('link[rel="preconnect"]').length).toBeGreaterThan(0);
  });
});
