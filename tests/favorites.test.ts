import { afterEach, describe, expect, it, vi } from "vitest";
import { BiliApi, BiliApiError } from "../src/content/api";
import { FavoriteService } from "../src/content/favorites";
import { SettingsRepository } from "../src/shared/settings";
import type { BiliFolder, QuickFolder, SettingsV1 } from "../src/shared/types";

class FakeApi extends BiliApi {
  active = false;
  stateReads = 0;
  writes: Array<{ aid: number; folderId: string; active: boolean }> = [];
  override async getViewerMid(): Promise<string> { return "10"; }
  override async getAid(): Promise<number> { return 99; }
  override async getFolders(): Promise<BiliFolder[]> {
    return [
      { id: "20", title: "快捷", favorite: this.active, mediaCount: 2 },
      { id: "30", title: "其它", favorite: true, mediaCount: 5 },
    ];
  }
  override async getFolderState(_mid: string, _aid: number, folderId: string): Promise<boolean> {
    if (folderId !== "20") throw new Error("wrong folder");
    this.stateReads += 1;
    return this.active;
  }
  override async setFolderState(aid: number, folderId: string, active: boolean): Promise<void> {
    this.writes.push({ aid, folderId, active });
    this.active = active;
  }
}

class MemorySettings extends SettingsRepository {
  value: SettingsV1 = { schemaVersion: 1, foldersByMid: { "10": { id: "20", title: "快捷" } }, playbackEnabled: true, themeFollowSystem: true, blockAutoNext: true };
  override async load(): Promise<SettingsV1> { return structuredClone(this.value); }
  override async save(value: SettingsV1): Promise<void> { this.value = structuredClone(value); }
  override async getFolder(mid: string): Promise<QuickFolder | null> { return this.value.foldersByMid[mid] ?? null; }
  override async setFolder(mid: string, folder: QuickFolder): Promise<void> { this.value.foldersByMid[mid] = folder; }
  override async clearFolder(mid: string): Promise<void> { delete this.value.foldersByMid[mid]; }
}

afterEach(() => { vi.useRealTimers(); });

describe("FavoriteService", () => {
  it("reloads subscribed video state after a focus or external setting invalidation", async () => {
    const api = new FakeApi();
    const service = new FavoriteService(api, new MemorySettings(), {
      chooseFolder: async () => null,
      showNotice: () => undefined,
    });
    const observed: string[] = [];
    const unsubscribe = service.subscribe("BV1abc", (snapshot) => observed.push(snapshot.status));
    await service.load("BV1abc", "high");
    service.invalidateContext();
    expect(service.snapshot("BV1abc").status).toBe("unknown");
    await service.refreshSubscribed();
    expect(service.snapshot("BV1abc").status).toBe("inactive");
    expect(observed.at(-1)).toBe("inactive");
    expect(api.stateReads).toBe(2);
    unsubscribe();
  });

  it("automatically selects the default folder on first toggle without opening a picker", async () => {
    const api = new FakeApi();
    const settings = new MemorySettings();
    settings.value.foldersByMid = {};
    const chooseFolder = vi.fn(async () => null);
    const service = new FavoriteService(api, settings, {
      chooseFolder,
      showNotice: () => undefined,
    });
    const unsubscribe = service.subscribe("BV1abc", () => undefined);

    const result = await service.toggle("BV1abc");

    expect(chooseFolder).not.toHaveBeenCalled();
    expect(settings.value.foldersByMid["10"]).toEqual({ id: "20", title: "快捷" });
    expect(result).toMatchObject({ status: "active", active: true, configured: true, folderId: "20" });
    expect(api.writes).toEqual([{ aid: 99, folderId: "20", active: true }]);
    unsubscribe();
  });

  it("toggles only the configured quick folder", async () => {
    const api = new FakeApi();
    const notices: string[] = [];
    const service = new FavoriteService(api, new MemorySettings(), {
      chooseFolder: async () => null,
      showNotice: (message) => notices.push(message),
    });
    expect((await service.load("BV1abc", "high")).active).toBe(false);
    expect(api.stateReads).toBe(1);
    expect((await service.toggle("BV1abc")).active).toBe(true);
    expect(api.writes).toEqual([{ aid: 99, folderId: "20", active: true }]);
    expect(api.stateReads).toBe(1);
    expect(notices).toEqual(["已收藏"]);
    expect((await service.toggle("BV1abc")).active).toBe(false);
    expect(api.writes[1]).toEqual({ aid: 99, folderId: "20", active: false });
    expect(notices).toEqual(["已收藏", "已取消收藏"]);
  });

  it("deduplicates concurrent toggles into one write", async () => {
    const api = new FakeApi();
    const service = new FavoriteService(api, new MemorySettings(), {
      chooseFolder: async () => null,
      showNotice: () => undefined,
    });
    await service.load("BV1abc", "high");
    const [first, second] = await Promise.all([service.toggle("BV1abc"), service.toggle("BV1abc")]);
    expect(first.active).toBe(true);
    expect(second.active).toBe(true);
    expect(api.writes).toHaveLength(1);
  });

  it("updates the icon immediately while a single write is pending", async () => {
    class DeferredApi extends FakeApi {
      release: () => void = () => {};
      gate = new Promise<void>((resolve) => { this.release = resolve; });
      override async setFolderState(aid: number, folderId: string, active: boolean): Promise<void> {
        this.writes.push({ aid, folderId, active });
        await this.gate;
        this.active = active;
      }
    }
    const api = new DeferredApi();
    const service = new FavoriteService(api, new MemorySettings(), {
      chooseFolder: async () => null,
      showNotice: () => undefined,
    });
    await service.load("BV1abc", "high");
    const first = service.toggle("BV1abc");
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    expect(service.snapshot("BV1abc")).toMatchObject({ status: "mutating", active: true });
    const second = service.toggle("BV1abc");
    expect(api.writes).toHaveLength(1);
    api.release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.active).toBe(true);
    expect(secondResult.active).toBe(true);
  });

  it("reconciles an uncertain write without submitting it twice", async () => {
    class UncertainApi extends FakeApi {
      override async setFolderState(aid: number, folderId: string, active: boolean): Promise<void> {
        this.writes.push({ aid, folderId, active });
        this.active = active;
        throw new BiliApiError("connection lost", "transport");
      }
    }
    const api = new UncertainApi();
    const service = new FavoriteService(api, new MemorySettings(), {
      chooseFolder: async () => null,
      showNotice: () => undefined,
    });
    await service.load("BV1abc", "high");
    expect((await service.toggle("BV1abc")).active).toBe(true);
    expect(api.writes).toHaveLength(1);
  });

  it("automatically switches to a remaining folder when the configured folder was deleted", async () => {
    class DeletedFolderApi extends FakeApi {
      override async getFolderState(_mid: string, _aid: number, folderId: string): Promise<boolean> {
        if (folderId === "20") throw new BiliApiError("快捷收藏夹不存在或已被删除", "folder-missing");
        this.stateReads += 1;
        return true;
      }
    }
    const settings = new MemorySettings();
    const notices: string[] = [];
    const service = new FavoriteService(new DeletedFolderApi(), settings, {
      chooseFolder: async () => null,
      showNotice: (message) => notices.push(message),
    });
    const result = await service.load("BV1abc", "high");
    expect(settings.value.foldersByMid["10"]).toEqual({ id: "30", title: "其它" });
    expect(result).toMatchObject({ configured: true, active: true, folderId: "30", folderTitle: "其它" });
    expect(notices).toContain("原收藏夹不存在，已切换到「其它」");
  });

  it("does not save a folder selection after a route change closes the manual folder picker", async () => {
    const api = new FakeApi();
    const settings = new MemorySettings();
    settings.value.foldersByMid = {};
    let closePicker: () => void = () => {};
    let pickerOpened = false;
    const picker = new Promise<BiliFolder | null>((resolve) => { closePicker = () => resolve(null); });
    const service = new FavoriteService(api, settings, {
      chooseFolder: () => { pickerOpened = true; return picker; },
      cancelFolderPicker: () => closePicker(),
      showNotice: () => undefined,
    });
    const selection = service.openFolderPicker();
    await vi.waitFor(() => expect(pickerOpened).toBe(true));
    service.resetRoute();
    expect(await selection).toBeNull();
    expect(settings.value.foldersByMid["10"]).toBeUndefined();
  });

  it("does not publish a stale state after route reset", async () => {
    let finishOld: (active: boolean) => void = () => {};
    class DeferredStateApi extends FakeApi {
      calls = 0;
      override async getFolderState(): Promise<boolean> {
        this.calls += 1;
        if (this.calls === 1) return new Promise<boolean>((resolve) => { finishOld = resolve; });
        return true;
      }
    }
    const api = new DeferredStateApi();
    const service = new FavoriteService(api, new MemorySettings(), { chooseFolder: async () => null, showNotice: () => undefined });
    const old = service.load("BV1abc");
    await vi.waitFor(() => expect(api.calls).toBe(1));
    service.resetRoute();
    const next = service.load("BV1abc");
    finishOld(false);
    await old;
    expect((await next).active).toBe(true);
    expect(service.snapshot("BV1abc")).toMatchObject({ status: "active", active: true });
  });

  it("does not let an earlier read overwrite a completed write", async () => {
    let finishOld: (active: boolean) => void = () => {};
    class DeferredStateApi extends FakeApi {
      calls = 0;
      override async getFolderState(): Promise<boolean> {
        this.calls += 1;
        if (this.calls === 1) return new Promise<boolean>((resolve) => { finishOld = resolve; });
        return this.active;
      }
    }
    const api = new DeferredStateApi();
    const service = new FavoriteService(api, new MemorySettings(), { chooseFolder: async () => null, showNotice: () => undefined });
    const old = service.load("BV1abc");
    await vi.waitFor(() => expect(api.calls).toBe(1));
    expect((await service.toggle("BV1abc")).active).toBe(true);
    finishOld(false);
    await old;
    expect(service.snapshot("BV1abc")).toMatchObject({ status: "active", active: true });
  });

  it("keeps settings on malformed reads and allows an explicit direct click", async () => {
    class BrokenStateApi extends FakeApi {
      override async getFolderState(): Promise<boolean> { throw new BiliApiError("missing fav_state", "invalid"); }
    }
    const settings = new MemorySettings();
    const service = new FavoriteService(new BrokenStateApi(), settings, { chooseFolder: async () => null, showNotice: () => undefined });
    expect((await service.load("BV1abc")).status).toBe("error");
    expect(settings.value.foldersByMid["10"]?.id).toBe("20");
    await service.toggle("BV1abc");
    expect(settings.value.foldersByMid["10"]?.id).toBe("20");
  });

  it("uses the folder ID when two folders share a title", async () => {
    class SameNameApi extends FakeApi {
      override async getFolderState(_mid: string, _aid: number, folderId: string): Promise<boolean> {
        return folderId === "30";
      }
    }
    const api = new SameNameApi();
    const settings = new MemorySettings();
    const service = new FavoriteService(api, settings, { chooseFolder: async () => null, showNotice: () => undefined });
    expect((await service.load("BV1abc")).active).toBe(false);
    await settings.setFolder("10", { id: "30", title: "快捷" });
    service.invalidateContext();
    await service.toggle("BV1abc");
    expect(api.writes).toEqual([{ aid: 99, folderId: "30", active: true }]);
  });

  it("does not publish an old folder write after the picker changes folders", async () => {
    class DeferredWriteApi extends FakeApi {
      release: () => void = () => {};
      gate = new Promise<void>((resolve) => { this.release = resolve; });
      override async setFolderState(aid: number, folderId: string, active: boolean): Promise<void> {
        this.writes.push({ aid, folderId, active });
        await this.gate;
      }
      override async getFolderState(): Promise<boolean> { return false; }
    }
    const api = new DeferredWriteApi();
    const notices: string[] = [];
    const service = new FavoriteService(api, new MemorySettings(), {
      chooseFolder: async (folders) => folders[1] ?? null,
      showNotice: (message) => notices.push(message),
    });
    const old = service.toggle("BV1abc");
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    await service.openFolderPicker();
    api.release();
    await old;
    expect(service.snapshot("BV1abc").folderTitle).not.toBe("快捷");
    expect(notices).not.toContain("已收藏到「快捷」");
  });
});

describe("favorite request reduction", () => {
  function make(api: BiliApi) {
    return new FavoriteService(api, new MemorySettings(), { chooseFolder: async () => null, showNotice: () => undefined });
  }

  it("merges forced refreshes while an identical read is still running", async () => {
    let finish: (value: boolean) => void = () => {};
    class SlowApi extends FakeApi {
      override async getFolderState(): Promise<boolean> {
        this.stateReads += 1;
        return new Promise((resolve) => { finish = resolve; });
      }
    }
    const api = new SlowApi();
    const service = make(api);
    const first = service.load("BV1abc");
    await vi.waitFor(() => expect(api.stateReads).toBe(1));
    const others = Array.from({ length: 20 }, () => service.load("BV1abc", "high", true));
    finish(true);
    await Promise.all([first, ...others]);
    expect(api.stateReads).toBe(1);
  });

  it("does not retry failed reads just because the same cover is hovered again", async () => {
    class BlockedApi extends FakeApi {
      override async getFolderState(): Promise<boolean> {
        this.stateReads += 1;
        throw new BiliApiError("paused", "rate-limit");
      }
    }
    const api = new BlockedApi();
    const service = make(api);
    await service.load("BV1abc");
    for (let i = 0; i < 20; i += 1) await service.load("BV1abc", "high");
    expect(api.stateReads).toBe(1);
    expect(service.snapshot("BV1abc").status).toBe("error");
  });

  it("does not repeatedly invalidate state when switching tabs", async () => {
    vi.useFakeTimers();
    const api = new FakeApi();
    const service = make(api);
    service.subscribe("BV1abc", () => undefined);
    await service.load("BV1abc");
    for (let i = 0; i < 30; i += 1) await service.refreshOnFocus();
    expect(api.stateReads).toBe(1);
    vi.advanceTimersByTime(60_001);
    await service.refreshOnFocus();
    for (let i = 0; i < 30; i += 1) await service.refreshOnFocus();
    expect(api.stateReads).toBe(2);
  });

  it("does not reconcile or retry a rate-limited write", async () => {
    class LimitedWriteApi extends FakeApi {
      override async setFolderState(aid: number, folderId: string, active: boolean): Promise<void> {
        this.writes.push({ aid, folderId, active });
        throw new BiliApiError("paused", "rate-limit", 412);
      }
    }
    const api = new LimitedWriteApi();
    const service = make(api);
    expect((await service.toggle("BV1abc")).status).toBe("error");
    expect(api.writes).toHaveLength(1);
    expect(api.stateReads).toBe(0);
  });
});

describe("instant state on the selected folder page", () => {
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });
  function page(mid = "10", folderId = "20") {
    vi.stubGlobal("location", new URL(`https://space.bilibili.com/${mid}/favlist?fid=${folderId}&ftype=create`));
    document.body.innerHTML = '<div class="items__item"><div class="bili-video-card"><a class="bili-cover-card" href="https://www.bilibili.com/video/BV1AuyxzuEnK/"><img></a></div></div>';
  }
  function make(api: FakeApi) {
    return new FavoriteService(api, new MemorySettings(), { chooseFolder: async () => null, showNotice: () => undefined });
  }

  it("shows blue immediately after one account confirmation and queries no per-video state", async () => {
    page(); const api = new FakeApi();
    const getAid = vi.spyOn(api, "getAid");
    const getViewer = vi.spyOn(api, "getViewerMid");
    const service = make(api);
    await service.warmFolderPage();
    const observe = vi.fn();
    service.subscribe("BV1AuyxzuEnK", observe);
    expect(observe).toHaveBeenLastCalledWith(expect.objectContaining({ active: true, status: "active" }));
    await service.load("BV1AuyxzuEnK");
    expect(getViewer).toHaveBeenCalledTimes(1);
    expect(getAid).not.toHaveBeenCalled();
    expect(api.stateReads).toBe(0);
    expect(api.writes).toHaveLength(0);
  });

  it("updates an already visible button when account confirmation finishes", async () => {
    page(); const service = make(new FakeApi()); const observe = vi.fn();
    service.subscribe("BV1AuyxzuEnK", observe);
    expect(observe).toHaveBeenLastCalledWith(expect.objectContaining({ status: "unknown" }));
    await service.warmFolderPage();
    expect(observe).toHaveBeenLastCalledWith(expect.objectContaining({ status: "active", active: true }));
  });

  it("shows blue and removes directly from any owned created folder, while ignoring another user's folder", async () => {
    page("10", "30");
    const api = new FakeApi();
    const service = make(api);
    await service.warmFolderPage();
    expect(service.snapshot("BV1AuyxzuEnK").active).toBe(true);
    expect((await service.load("BV1AuyxzuEnK")).active).toBe(true);
    expect(api.stateReads).toBe(0);
    await service.toggle("BV1AuyxzuEnK");
    expect(api.writes).toEqual([{ aid: 99, folderId: "30", active: false }]);
    expect(service.snapshot("BV1AuyxzuEnK").active).toBe(false);

    // Another user's favorites folder is treated like a normal external video list.
    page("99", "30");
    const otherApi = new FakeApi();
    const otherService = make(otherApi);
    await otherService.warmFolderPage();
    expect(otherService.snapshot("BV1AuyxzuEnK").active).toBe(false);
    expect((await otherService.load("BV1AuyxzuEnK")).active).toBe(false);
    expect(otherApi.stateReads).toBe(1);
  });

  it("shows blue immediately on default /favlist URL without fid parameter and removes from default folder", async () => {
    vi.stubGlobal("location", new URL("https://space.bilibili.com/10/favlist"));
    document.body.innerHTML = '<div id="biliMainHeader"><div class="header-avatar-wrap"><a class="header-entry-avatar" href="https://space.bilibili.com/10"></a></div></div><div class="fav-video-list"><a href="https://www.bilibili.com/video/BV1AuyxzuEnK/"><img></a></div>';
    const api = new FakeApi();
    const service = make(api);
    expect(service.snapshot("BV1AuyxzuEnK").active).toBe(true);
    await service.warmFolderPage();
    await service.toggle("BV1AuyxzuEnK");
    expect(api.writes).toEqual([{ aid: 99, folderId: "20", active: false }]);
  });

  it("uses the visible blue remove intent without a preflight read", async () => {
    page(); const api = new FakeApi(); const service = make(api);
    await service.warmFolderPage();
    expect(service.snapshot("BV1AuyxzuEnK").active).toBe(true);
    api.active = false; // Removed elsewhere while this page still shows the card.
    await service.toggle("BV1AuyxzuEnK");
    expect(api.stateReads).toBe(0);
    expect(api.writes).toEqual([{ aid: 99, folderId: "20", active: false }]);
  });
});


it("does not trust leftover cards after a SPA folder-route change", async () => {
  vi.stubGlobal("location", new URL("https://space.bilibili.com/10/favlist?fid=30&ftype=create"));
  document.body.innerHTML = '<div class="items__item"><div class="bili-video-card"><a class="bili-cover-card" href="https://www.bilibili.com/video/BV1AuyxzuEnK/"><img></a></div></div>';
  const api = new FakeApi();
  const service = new FavoriteService(api, new MemorySettings(), { chooseFolder: async () => null, showNotice: () => undefined });
  try {
    vi.stubGlobal("location", new URL("https://space.bilibili.com/10/favlist?fid=20&ftype=create"));
    service.resetRoute();
    await service.warmFolderPage();
    expect((await service.load("BV1AuyxzuEnK")).active).toBe(false);
    expect(api.stateReads).toBe(1);
  } finally { vi.unstubAllGlobals(); document.body.innerHTML = ""; }
});

describe("accepted cover click intent", () => {
  function make(api: FakeApi, settings = new MemorySettings()) {
    return new FavoriteService(api, settings, { chooseFolder: async () => null, showNotice: () => undefined });
  }

  it("updates a blue button immediately while fresh identity checks are pending, with one write for repeated clicks", async () => {
    class SlowIdentityApi extends FakeApi {
      release: () => void = () => {};
      gate = new Promise<void>((resolve) => { this.release = resolve; });
      override async getViewerMid(_signal?: AbortSignal, fresh = false): Promise<string> {
        if (fresh) await this.gate;
        return "10";
      }
    }
    const api = new SlowIdentityApi(); api.active = true;
    const service = make(api);
    await service.load("BV1abc");
    const operation = service.toggle("BV1abc", false);
    expect(service.snapshot("BV1abc")).toMatchObject({ status: "mutating", active: false });
    expect(api.writes).toHaveLength(0);
    const duplicate = service.toggle("BV1abc", false);
    await service.load("BV1abc", "high", true);
    expect(api.stateReads).toBe(1);
    api.release();
    await Promise.all([operation, duplicate]);
    expect(api.writes).toEqual([{ aid: 99, folderId: "20", active: false }]);
    expect(service.snapshot("BV1abc")).toMatchObject({ status: "inactive", active: false });
  });

  it("does not re-add a video when the user's explicit remove intent is already satisfied", async () => {
    const api = new FakeApi(); api.active = true;
    const service = make(api); await service.load("BV1abc");
    api.active = false;
    expect((await service.toggle("BV1abc", false)).active).toBe(false);
    expect(api.writes).toEqual([{aid:99,folderId:"20",active:false}]);
    expect(api.stateReads).toBe(1);
  });

  it("restores the previous blue state and reports a rejected direct write", async () => {
    class LimitedIdentityApi extends FakeApi {
      override async setFolderState(aid: number, folderId: string, active: boolean): Promise<void> {
        this.writes.push({aid,folderId,active});
        throw new BiliApiError("paused", "rate-limit");
      }
    }
    const api = new LimitedIdentityApi(); api.active = true;
    const service = make(api); await service.load("BV1abc");
    const operation = service.toggle("BV1abc", false);
    expect(service.snapshot("BV1abc").active).toBe(false);
    expect(await operation).toMatchObject({ status: "error", active: true, message: "paused" });
    expect(api.writes).toHaveLength(1);
    expect(api.stateReads).toBe(1);
  });

  it("settles pending feedback when the account has no folders at all", async () => {
    class EmptyFoldersApi extends FakeApi {
      override async getFolders(): Promise<BiliFolder[]> { return []; }
    }
    const api = new EmptyFoldersApi(); const settings = new MemorySettings(); settings.value.foldersByMid = {};
    const close = vi.fn();
    const service = new FavoriteService(api, settings, { chooseFolder: async () => null, showNotice: () => undefined, showPending: () => close });
    await service.toggle("BV1abc", true);
    expect(close).not.toHaveBeenCalled();
    expect(service.snapshot("BV1abc").status).not.toBe("mutating");
    expect(api.writes).toHaveLength(0);
  });
});


describe("instant final click intent", () => {
  it("flips every click and coalesces a rapid add/remove before preflight into zero writes", async () => {
    class HeldIdentity extends FakeApi {
      release: () => void = () => {};
      gate = new Promise<void>(resolve => { this.release = resolve; });
      override async getViewerMid(_signal?: AbortSignal, fresh = false): Promise<string> {
        if (fresh) await this.gate;
        return "10";
      }
    }
    const api = new HeldIdentity(); const notice = vi.fn(); const pending = vi.fn();
    const service = new FavoriteService(api, new MemorySettings(), {chooseFolder: async () => null, showNotice: notice, showPending: pending});
    await service.load("BV1abc");
    const first = service.toggle("BV1abc", true);
    expect(service.snapshot("BV1abc").active).toBe(true);
    const second = service.toggle("BV1abc", false);
    expect(service.snapshot("BV1abc").active).toBe(false);
    api.release(); await Promise.all([first, second]);
    expect(api.writes).toHaveLength(0);
    expect(api.stateReads).toBe(1);
    expect(service.snapshot("BV1abc")).toMatchObject({active:false,status:"inactive"});
    expect(notice).toHaveBeenCalledWith("已取消收藏", 2000); expect(pending).not.toHaveBeenCalled();
  });

  it("keeps the last visible choice while an earlier write completes, then writes the final target once", async () => {
    class HeldWrite extends FakeApi {
      release: () => void = () => {};
      gate = new Promise<void>(resolve => { this.release = resolve; });
      override async setFolderState(aid: number, folderId: string, active: boolean): Promise<void> {
        this.writes.push({aid,folderId,active});
        if (this.writes.length === 1) await this.gate;
        this.active = active;
      }
    }
    const api = new HeldWrite(); const notice = vi.fn();
    const service = new FavoriteService(api, new MemorySettings(), {chooseFolder: async () => null, showNotice: notice});
    await service.load("BV1abc");
    const first = service.toggle("BV1abc", true);
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    const observed: boolean[] = []; const unsubscribe = service.subscribe("BV1abc", s => observed.push(s.active));
    observed.length = 0;
    const second = service.toggle("BV1abc", false);
    service.toggle("BV1abc", true); service.toggle("BV1abc", false);
    expect(service.snapshot("BV1abc").active).toBe(false);
    observed.length = 0;
    api.release(); await Promise.all([first, second]);
    expect(observed.every(active => !active)).toBe(true);
    expect(api.writes.map(w => w.active)).toEqual([true,false]);
    expect(api.active).toBe(false); expect(notice).toHaveBeenLastCalledWith("已取消收藏", 2000); unsubscribe();
  });
});
