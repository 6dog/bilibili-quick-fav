import { afterEach, describe, expect, it, vi } from "vitest";
import { FavoriteService } from "../src/content/favorites";
import { BiliApi, BiliApiError } from "../src/content/api";
import { SettingsRepository } from "../src/shared/settings";
import type { QuickFolder } from "../src/shared/types";
import { FavoriteCache, type ConfirmedFavorite, type FavoriteScope } from "../src/shared/favorite-cache";
import type { FavoriteSync } from "../src/content/favorite-sync";
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return {promise,resolve}; }
class Api extends BiliApi {
  active = false; reads = 0; writes: boolean[] = [];
  override async getViewerMid() { return "10"; }
  override async getAid(_bvid: string) { return 99; }
  override async getFolderState() { this.reads++; return this.active; }
  override async setFolderState(_aid: number, _folder: string, active: boolean) { this.writes.push(active); this.active = active; }
}
class Settings extends SettingsRepository {
  folder: QuickFolder = {id:"20",title:"快捷"};
  override async getFolder() { return this.folder; }
}
const noSync: FavoriteSync = {read: async () => null, confirm: async () => {}, subscribe: () => () => {}};
function setup(api = new Api(), settings = new Settings(), sync = noSync) {
  const notice = vi.fn();
  const service = new FavoriteService(api, settings, {chooseFolder: async () => null, showNotice: notice}, sync);
  return {api,settings,service,notice};
}
function header(mid="10") {
  document.body.innerHTML = `<div id="biliMainHeader"><div class="header-avatar-wrap"><a class="header-entry-avatar" href="https://space.bilibili.com/${mid}"></a></div></div>`;
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });
describe("confirmed versus optimistic favorite state", () => {
  it("immediately changes an unknown button, then confirms only after the POST", async () => {
    const held = gate<void>(); const api = new Api();
    const post = vi.spyOn(api,"setFolderState").mockImplementation(async () => { await held.promise; });
    const {service,notice} = setup(api); header(); await service.prepareContext();
    const operation = service.toggle("BV1abc",true);
    expect(service.snapshot("BV1abc")).toMatchObject({active:true,confirmedActive:null,desiredActive:true});
    expect(notice).toHaveBeenLastCalledWith("已提交收藏",1200);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(api.reads).toBe(0); held.resolve(); await operation;
    expect(service.snapshot("BV1abc")).toMatchObject({active:true,confirmedActive:true,desiredActive:null});
    expect(notice).toHaveBeenLastCalledWith("已收藏",2000);
  });
  it("does not turn a definite failure into a fake confirmation timestamp", async () => {
    const api = new Api(); const {service,notice} = setup(api);
    vi.spyOn(api,"setFolderState").mockRejectedValue(new BiliApiError("rejected","response"));
    await service.toggle("BV1abc",true);
    expect(service.snapshot("BV1abc")).toMatchObject({active:false,confirmedActive:null,desiredActive:null,status:"error"});
    expect(service.snapshot("BV1abc").checkedAt).toBeUndefined();
    expect(notice.mock.calls.some(([text]) => text === "已收藏")).toBe(false);
  });
  it("restores the last confirmed blue after a rejected cancel, without refreshing its age", async () => {
    const api = new Api(); api.active = true; const {service} = setup(api);
    await service.load("BV1abc"); const checkedAt = service.snapshot("BV1abc").checkedAt;
    vi.spyOn(api,"setFolderState").mockRejectedValue(new BiliApiError("blocked","rate-limit"));
    await service.toggle("BV1abc",false);
    expect(service.snapshot("BV1abc")).toMatchObject({active:true,confirmedActive:true,desiredActive:null,checkedAt});
    expect(api.reads).toBe(1);
  });
  it("uses one reconciliation read after an uncertain write, without resubmission", async () => {
    const api = new Api(); const {service,notice} = setup(api);
    vi.spyOn(api,"setFolderState").mockImplementation(async () => { api.active = true; throw new BiliApiError("lost","transport"); });
    await service.toggle("BV1abc",true);
    expect(api.setFolderState).toHaveBeenCalledTimes(1); expect(api.reads).toBe(1);
    expect(service.snapshot("BV1abc").confirmedActive).toBe(true);
    expect(notice).toHaveBeenLastCalledWith("已收藏",2000);
  });
  it("marks unresolved transport outcomes unknown and permits an explicit retry", async () => {
    const api = new Api(); const {service,notice} = setup(api);
    const post = vi.spyOn(api,"setFolderState").mockRejectedValueOnce(new BiliApiError("lost","transport"));
    vi.spyOn(api,"getFolderState").mockRejectedValue(new BiliApiError("offline","transport"));
    await service.toggle("BV1abc",true);
    expect(service.snapshot("BV1abc")).toMatchObject({confirmedActive:null,desiredActive:null,active:false});
    expect(service.snapshot("BV1abc").checkedAt).toBeUndefined();
    expect(notice).toHaveBeenLastCalledWith("结果未确认，请稍后查看收藏夹",3200);
    await service.toggle("BV1abc",true); expect(post).toHaveBeenCalledTimes(2);
  });
  it("ignores a read started in the same millisecond as a completed write", async () => {
    vi.spyOn(Date,"now").mockReturnValue(123456);
    const held = gate<boolean>(); const api = new Api(); const {service} = setup(api);
    vi.spyOn(api,"getFolderState").mockImplementation(() => held.promise);
    const read = service.load("BV1abc");
    await vi.waitFor(() => expect(api.getFolderState).toHaveBeenCalledTimes(1));
    await service.toggle("BV1abc",true); held.resolve(false); await read;
    expect(service.snapshot("BV1abc")).toMatchObject({active:true,confirmedActive:true});
    vi.restoreAllMocks();
  });
  it("does not abort or clear an in-flight write on a later focus refresh", async () => {
    vi.useFakeTimers(); const held = gate<void>(); const api = new Api(); const {service} = setup(api);
    await service.load("BV1abc"); service.subscribe("BV1abc", () => {});
    const post = vi.spyOn(api,"setFolderState").mockImplementation(async () => { await held.promise; });
    const operation = service.toggle("BV1abc",true);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    vi.advanceTimersByTime(61_000); await service.refreshOnFocus();
    expect(service.snapshot("BV1abc")).toMatchObject({status:"mutating",active:true,confirmedActive:false});
    expect(api.reads).toBe(1); held.resolve(); await operation;
    expect(service.snapshot("BV1abc").confirmedActive).toBe(true);
  });
  it("settles a submitted old-route write into its original cache without repainting the new route", async () => {
    const held = gate<void>(); const api = new Api(); const confirm = vi.fn(async () => {});
    const {service,notice} = setup(api,new Settings(),{...noSync,confirm});
    const post = vi.spyOn(api,"setFolderState").mockImplementation(async () => { await held.promise; });
    const operation = service.toggle("BV1abc",true);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    service.resetRoute(); held.resolve(); await operation;
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({mid:"10",folderId:"20",bvid:"BV1abc",active:true}));
    expect(service.snapshot("BV1abc").confirmedActive).toBeNull();
    expect(notice.mock.calls.some(([text]) => text === "已收藏")).toBe(false);
  });
  it("does not let an earlier video's completion replace a later action's notice", async () => {
    const held = gate<void>(); const api = new Api(); const {service,notice} = setup(api);
    vi.spyOn(api,"getAid").mockImplementation(async bvid => bvid === "BVfirst" ? 1 : 2);
    vi.spyOn(api,"setFolderState").mockImplementation(async aid => { if (aid === 1) await held.promise; });
    const first = service.toggle("BVfirst",true);
    await vi.waitFor(() => expect(api.setFolderState).toHaveBeenCalledTimes(1));
    await service.toggle("BVsecond",false); held.resolve(); await first;
    expect(notice).toHaveBeenLastCalledWith("已取消收藏",2000);
  });
  it("does not repaint a removed video blue from stale owned-folder cards after focus", async () => {
    vi.stubGlobal("location",new URL("https://space.bilibili.com/10/favlist?fid=20&ftype=create"));
    header(); document.body.insertAdjacentHTML("beforeend",'<div class="items__item"><div class="bili-video-card"><a class="bili-cover-card" href="https://www.bilibili.com/video/BV1abc/"></a></div></div>');
    const api = new Api(); api.active = true; const {service} = setup(api);
    await service.warmFolderPage(); expect(service.snapshot("BV1abc").active).toBe(true);
    await service.toggle("BV1abc",false); service.invalidateContext(); await service.warmFolderPage();
    expect((await service.load("BV1abc")).active).toBe(false);
    expect(api.reads).toBe(1);
  });
});

class SyncBus {
  cache = new FavoriteCache(); listeners = new Set<(record: ConfirmedFavorite) => void>();
  endpoint(): FavoriteSync {
    const own = new Set<(record: ConfirmedFavorite) => void>();
    return {
      read: async (scope: FavoriteScope) => this.cache.read(scope),
      confirm: async record => { const saved = this.cache.remember(record); for (const fn of this.listeners) if (!own.has(fn)) fn(saved); },
      subscribe: fn => { own.add(fn); this.listeners.add(fn); return () => {own.delete(fn);this.listeners.delete(fn);}; },
    };
  }
}
describe("cross-page confirmed state", () => {
  it("updates a second page immediately and lets its next click cancel, without extra reads", async () => {
    header(); const bus = new SyncBus(); const api = new Api();
    const a = setup(api,new Settings(),bus.endpoint()), b = setup(api,new Settings(),bus.endpoint());
    await Promise.all([a.service.prepareContext(),b.service.prepareContext()]);
    await a.service.toggle("BV1abc",true);
    expect(b.service.snapshot("BV1abc")).toMatchObject({active:true,confirmedActive:true,desiredActive:null});
    await b.service.toggle("BV1abc",false);
    expect(a.service.snapshot("BV1abc").confirmedActive).toBe(false);
    expect(api.writes).toEqual([true,false]); expect(api.reads).toBe(0);
  });
  it("uses a cached removal rather than stale cards when a new page subscribes", async () => {
    vi.stubGlobal("location",new URL("https://space.bilibili.com/10/favlist?fid=20&ftype=create"));
    header(); document.body.insertAdjacentHTML("beforeend",'<div class="items__item"><div class="bili-video-card"><a class="bili-cover-card" href="https://www.bilibili.com/video/BV1abc/"></a></div></div>');
    const bus = new SyncBus(), api = new Api();
    const a = setup(api,new Settings(),bus.endpoint()); await a.service.prepareContext();
    await a.service.toggle("BV1abc",false);
    // Even when an existing card supplied a no-op confirmation, a completed
    // explicit removal must be visible to the second page through the relay.
    const b = setup(api,new Settings(),bus.endpoint()); await b.service.prepareContext();
    expect((await b.service.load("BV1abc")).active).toBe(false);
  });
  it("never applies a broadcast to another selected folder", async () => {
    header(); const bus = new SyncBus(), api = new Api(), other = new Settings(); other.folder={id:"30",title:"其他"};
    const a = setup(api,new Settings(),bus.endpoint()), b = setup(api,other,bus.endpoint());
    await Promise.all([a.service.prepareContext(),b.service.prepareContext()]);
    await a.service.toggle("BV1abc",true);
    expect(b.service.snapshot("BV1abc").confirmedActive).toBeNull();
  });
  it("invalidates an old pending read when a newer mutation arrives from another page", async () => {
    header(); const bus = new SyncBus(), a = setup(new Api(),new Settings(),bus.endpoint());
    const api = new Api(), held=gate<boolean>(); vi.spyOn(api,"getFolderState").mockImplementation(() => held.promise);
    const b = setup(api,new Settings(),bus.endpoint()); await a.service.prepareContext();
    const read = b.service.load("BV1abc"); await vi.waitFor(() => expect(api.getFolderState).toHaveBeenCalledTimes(1));
    await a.service.toggle("BV1abc",true); held.resolve(false); await read;
    expect(b.service.snapshot("BV1abc").confirmedActive).toBe(true);
  });
});
