import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { BiliApi, BiliApiError, favoriteMutationBody } from "../src/content/api";

beforeEach(() => {
  document.body.innerHTML = "";
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => ({ allowed: true, retryAt: Date.now(), blocked: false })) } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("favoriteMutationBody", () => {
  it("adds only the selected quick folder", () => {
    const body = favoriteMutationBody(100, "200", true, "csrf");
    expect(body.get("add_media_ids")).toBe("200");
    expect(body.has("del_media_ids")).toBe(false);
  });

  it("removes only the selected quick folder", () => {
    const body = favoriteMutationBody(100, "200", false, "csrf");
    expect(body.get("del_media_ids")).toBe("200");
    expect(body.has("add_media_ids")).toBe(false);
  });

  it("times out a stalled request without retrying it", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);
    const result = new BiliApi().getViewerMid(undefined, true);
    const rejection = expect(result).rejects.toMatchObject({ kind: "transport" });
    await vi.advanceTimersByTimeAsync(8_001);
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not fetch with a signal that was already cancelled", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();
    await expect(new BiliApi().getViewerMid(controller.signal)).rejects.toMatchObject({ kind: "cancelled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats missing favorite state as unknown and never as false", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      code: 0, data: { count: 1, list: [{ id: 20, title: "快捷" }] },
    }), { status: 200 })));
    await expect(new BiliApi().getFolderState("10", 99, "20")).rejects.toMatchObject({ kind: "invalid" });
  });
});

describe("request protection", () => {
  it.each([412, 429])("reports HTTP %i without creating a local cooldown or retrying", async (status) => {
    const fetchMock = vi.fn(async () => new Response("blocked", { status }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(new BiliApi().getFolderState("10", 99, "20")).rejects.toMatchObject({ kind: "rate-limit" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("submits directly even if old cooldown data or a budget worker would block", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => ({ allowed: false, blocked: true, retryAt: Date.now() + 1_800_000 })) } });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({code:0,data:null})));
    vi.stubGlobal("fetch", fetchMock); document.cookie = "bili_jct=test; path=/";
    const api = new BiliApi();
    await api.setFolderState(99, "20", true); await api.setFolderState(99, "20", false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("does not require the old budget worker for a direct write", async () => {
    vi.mocked(chrome.runtime.sendMessage).mockRejectedValue(new Error("disconnected"));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({code:0,data:null})));
    vi.stubGlobal("fetch", fetchMock); document.cookie = "bili_jct=test; path=/";
    await new BiliApi().setFolderState(99, "20", true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("reads later folder pages and never uses list-all", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: { count: 2, has_more: true, list: [{ id: 30, title: "其他", fav_state: 0 }] } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: { count: 2, has_more: false, list: [{ id: 20, title: "快捷", fav_state: 1 }] } })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await new BiliApi().getFolderState("10", 99, "20")).toBe(true);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      expect.stringContaining("/created/list?up_mid=10&pn=1&ps=20&type=2&rid=99"),
      expect.stringContaining("/created/list?up_mid=10&pn=2&ps=20&type=2&rid=99"),
    ]);
  });

  it("does not treat an incomplete folder listing as deletion", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { count: 1, list: [] } }))));
    await expect(new BiliApi().getFolderState("10", 99, "20")).rejects.toMatchObject({ kind: "invalid" });
  });
});

it("resolves a normal video number locally without consuming any request budget", async () => {
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  expect(await new BiliApi().getAid("BV1AuyxzuEnK")).toBe(117649254259593);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
});

describe('mutation argument boundary',()=>{
 it.each(['20,30','0','-1',' 20','20&del_media_ids=30'])('never submits multiple or malformed folder IDs: %s',async id=>{
  const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);document.cookie='bili_jct=test; path=/';
  expect(()=>favoriteMutationBody(100,id,false,'test')).toThrow(BiliApiError);
  await expect(new BiliApi().setFolderState(100,id,false)).rejects.toMatchObject({kind:'invalid'});expect(fetchMock).not.toHaveBeenCalled();
 });
});
