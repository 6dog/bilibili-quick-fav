import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { displayedViewerMid, waitForDisplayedViewer } from "../src/content/displayed-viewer";
import { BiliApi } from "../src/content/api";
import { FavoriteService } from "../src/content/favorites";
import { SettingsRepository } from "../src/shared/settings";

function header(mid: string) {
  return `<div id="biliMainHeader"><div class="header-avatar-wrap"><a class="header-entry-avatar" href="https://space.bilibili.com/${mid}"></a></div></div>`;
}
beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("reuse native displayed viewer for reads", () => {
  it("uses only the native navigation avatar, not the video author's profile", () => {
    document.body.innerHTML = '<a class="header-entry-avatar" href="https://space.bilibili.com/99"></a>';
    expect(displayedViewerMid()).toBeNull();
    document.body.innerHTML += header("10");
    expect(displayedViewerMid()).toBe("10");
  });

  it.each(["https://evil.example/10", "https://space.bilibili.com/10/favlist", "http://space.bilibili.com/10", "https://space.bilibili.com/0"])("rejects an ambiguous avatar URL %s", (href) => {
    document.body.innerHTML = header("10");
    document.querySelector("a")!.href = href;
    expect(displayedViewerMid()).toBeNull();
  });

  it("rejects conflicting navigation viewers during an account transition", () => {
    document.body.innerHTML = header("10") + header("11");
    expect(displayedViewerMid()).toBeNull();
  });

  it("uses no fetch or budget slot when the page already identifies its viewer", async () => {
    document.body.innerHTML = header("10");
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const sendMessage = vi.fn(); vi.stubGlobal("chrome", { runtime: { sendMessage } });
    expect(await new BiliApi().getViewerMid()).toBe("10");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "QFAV_API_BUDGET" }));
  });

  it("waits for the native header rather than making a duplicate request", async () => {
    const pending = waitForDisplayedViewer();
    document.body.innerHTML = header("10");
    expect(await pending).toBe("10");
  });

  it("falls back after 500ms when the page has no reliable viewer", async () => {
    vi.useFakeTimers();
    const pending = waitForDisplayedViewer();
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toBeNull();
  });

  it("cancels promptly if the route changes while waiting for the header", async () => {
    const controller = new AbortController();
    const pending = waitForDisplayedViewer(controller.signal);
    controller.abort();
    await expect(pending).rejects.toHaveProperty("name", "AbortError");
  });

  it("always reads the live API for a fresh identity check", async () => {
    document.body.innerHTML = header("10");
    const fetchMock = vi.fn(async (_url: string | URL | Request) => new Response(JSON.stringify({ code: 0, data: { mid: 11 } })));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => ({ allowed: true, retryAt: Date.now(), blocked: false })) } });
    expect(await new BiliApi().getViewerMid(undefined, true)).toBe("11");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith({ type: "QFAV_DISPLAY_VIEWER", action: "read" });
  });

  it("posts directly using the displayed account and selected folder without a nav or state preflight", async () => {
    document.body.innerHTML = header("10"); document.cookie = "bili_jct=test; path=/";
    class Settings extends SettingsRepository {
      override async getFolder() { return { id: "20", title: "快捷" }; }
    }
    const fetchMock = vi.fn(async (_url: string | URL | Request) => new Response(JSON.stringify({code:0,data:null})));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => ({})) } });
    const notice = vi.fn();
    const service = new FavoriteService(new BiliApi(), new Settings(), {chooseFolder: async () => null, showNotice: notice});
    await service.toggle("BV1AuyxzuEnK", true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toContain("/x/v3/fav/resource/deal");
    expect(notice).toHaveBeenCalledWith("已收藏", 2000);
  });

  it("cancels when the visible account changes before a direct write", async () => {
    document.body.innerHTML = header("10"); document.cookie = "bili_jct=test; path=/";
    class Settings extends SettingsRepository {
      override async getFolder() { document.body.innerHTML = header("11"); return {id:"20",title:"快捷"}; }
    }
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => ({})) } });
    const service = new FavoriteService(new BiliApi(), new Settings(), {chooseFolder: async () => null, showNotice: () => undefined});
    await service.toggle("BV1AuyxzuEnK", true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

});

it("uses a recently confirmed viewer without fetching or reserving an API slot", async () => {
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  const sendMessage = vi.fn(async () => ({ mid: "10" }));
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  expect(await new BiliApi().getViewerMid()).toBe("10");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(sendMessage).toHaveBeenCalledWith({ type: "QFAV_DISPLAY_VIEWER", action: "read" });
});

it("prefers the displayed current viewer over an old cached viewer", async () => {
  document.body.innerHTML = header("11");
  const sendMessage = vi.fn(async () => ({ mid: "10" }));
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  expect(await new BiliApi().getViewerMid()).toBe("11");
  expect(sendMessage).toHaveBeenCalledWith({ type: "QFAV_DISPLAY_VIEWER", action: "remember", mid: "11" });
  expect(sendMessage).not.toHaveBeenCalledWith({ type: "QFAV_DISPLAY_VIEWER", action: "read" });
});


it("observes native identity changes but ignores unrelated profile links", async () => {
  const {observeDisplayedViewer} = await import("../src/content/displayed-viewer");
  document.body.innerHTML = header("10"); const changed = vi.fn();
  const stop = observeDisplayedViewer(changed);
  document.body.insertAdjacentHTML("beforeend",'<a href="https://space.bilibili.com/99">作者</a>');
  await Promise.resolve(); expect(changed).not.toHaveBeenCalled();
  document.querySelector(".header-entry-avatar")!.setAttribute("href","https://space.bilibili.com/11");
  await Promise.resolve(); expect(changed).toHaveBeenCalledTimes(1); stop();
});
