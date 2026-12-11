import type { ExtensionStatus, FavoriteSnapshot, QuickFolder } from "../shared/types";
import { DEFAULT_PLAYBACK_RATE, EXTENSION_VERSION } from "../shared/types";
import { SettingsRepository } from "../shared/settings";
import { favoriteKey, type ConfirmedFavorite } from "../shared/favorite-cache";
import { folderPage, listedInFolder } from "./folder-page";
import { BiliApi, BiliApiError } from "./api";
import { displayedViewerMid } from "./displayed-viewer";
import { OverlayUi } from "./overlay";
import { RuntimeFavoriteSync, type FavoriteSync } from "./favorite-sync";
import { TaskQueue, type QueuedTaskHandle } from "./task-queue";

type Subscriber = (snapshot: FavoriteSnapshot) => void;
type Context = { mid: string; folder: QuickFolder | null };
type SnapshotInput = Omit<FavoriteSnapshot, "confirmedActive" | "desiredActive" | "revision"> & Partial<Pick<FavoriteSnapshot, "confirmedActive" | "desiredActive" | "revision">>;
interface Operation { epoch: number; target: boolean; notice: number; promise?: Promise<FavoriteSnapshot> }
const CACHE_MS = 60_000;
const INITIAL_SNAPSHOT: FavoriteSnapshot = { status: "unknown", active: false, confirmedActive: null, desiredActive: null, revision: 0, configured: false, folderTitle: null };

export class FavoriteService {
  readonly #entries = new Map<string, FavoriteSnapshot>();
  readonly #subscribers = new Map<string, Set<Subscriber>>();
  readonly #aidCache = new Map<string, number>();
  readonly #stateLoads = new Map<string, QueuedTaskHandle<FavoriteSnapshot>>();
  readonly #operations = new Map<string, Operation>();
  readonly #revisions = new Map<string, number>();
  readonly #errorAt = new Map<string, number>();
  // A mutation supersedes cards left behind in this document, including after focus changes.
  readonly #documentMutations = new Set<string>();
  readonly #queue = new TaskQueue(2);
  readonly #ownFolderChanges = new Map<string, string>();
  #midPromise: Promise<string> | null = null;
  #midCheckedAt = 0;
  #verifiedIdentity = false;
  #generation = new AbortController();
  #epoch = 0;
  #noticeVersion = 0;
  #lastFocusRefresh = Date.now();
  #displayContext: Context | null = null;
  #allowFolderEvidence = true;

  constructor(
    readonly api: BiliApi,
    readonly settings: SettingsRepository,
    readonly ui: Pick<OverlayUi, "chooseFolder" | "showNotice"> & Partial<Pick<OverlayUi, "cancelFolderPicker" | "showPending">>,
    readonly sync: FavoriteSync = new RuntimeFavoriteSync(),
  ) {
    this.sync.subscribe((record) => this.receiveConfirmed(record));
  }

  private revision(bvid: string): number { return this.#revisions.get(bvid) ?? 0; }
  private advance(bvid: string): number {
    const next = this.revision(bvid) + 1; this.#revisions.set(bvid, next); return next;
  }
  private evidence(bvid: string, context: Context): boolean {
    return !!context.folder && this.#allowFolderEvidence
      && !this.#documentMutations.has(favoriteKey({ mid: context.mid, folderId: context.folder.id, bvid }))
      && listedInFolder(bvid, context.mid, context.folder.id);
  }
  snapshot(bvid: string): FavoriteSnapshot {
    const saved = this.#entries.get(bvid);
    if (saved) return saved;
    const context = this.#displayContext;
    if (context?.folder && this.evidence(bvid, context)) {
      return { ...INITIAL_SNAPSHOT, status: "active", active: true, confirmedActive: true,
        configured: true, folderTitle: context.folder.title, folderId: context.folder.id,
        mid: context.mid, checkedAt: Date.now(), revision: this.revision(bvid) };
    }
    return { ...INITIAL_SNAPSHOT, revision: this.revision(bvid) };
  }

  async prepareContext(): Promise<void> {
    try { await this.context(false, this.#epoch); } catch { /* A click/read will report an actionable failure. */ }
  }
  async warmFolderPage(): Promise<void> {
    const page = folderPage();
    if (!page || !this.#allowFolderEvidence) return;
    const epoch = this.#epoch;
    const selected = await this.settings.getFolder(page.mid);
    if (!this.current(epoch) || selected?.id !== page.folderId) return;
    try {
      await this.context(false, epoch);
      if (!this.current(epoch)) return;
      await Promise.all([...this.#subscribers.keys()].map(bvid => this.load(bvid, "high")));
    } catch { /* Hover or a click reports failures. */ }
  }
  subscribe(bvid: string, subscriber: Subscriber): () => void {
    let group = this.#subscribers.get(bvid);
    if (!group) { group = new Set(); this.#subscribers.set(bvid, group); }
    group.add(subscriber); subscriber(this.snapshot(bvid));
    return () => { group?.delete(subscriber); if (!group?.size) this.#subscribers.delete(bvid); };
  }
  private publish(bvid: string, input: SnapshotInput): FavoriteSnapshot {
    const previous = this.snapshot(bvid);
    const confirmedActive = input.confirmedActive !== undefined ? input.confirmedActive
      : input.status === "active" || input.status === "inactive" ? input.active : previous.confirmedActive;
    const desiredActive = input.desiredActive !== undefined ? input.desiredActive
      : input.status === "mutating" ? input.active : null;
    const snapshot: FavoriteSnapshot = { ...input, confirmedActive, desiredActive,
      active: desiredActive ?? confirmedActive ?? false, revision: this.revision(bvid) };
    this.#entries.set(bvid, snapshot);
    for (const subscriber of this.#subscribers.get(bvid) ?? []) subscriber(snapshot);
    return snapshot;
  }
  private current(epoch: number): boolean { return epoch === this.#epoch && !this.#generation.signal.aborted; }
  private readCurrent(epoch: number, revision: number, bvid: string): boolean {
    return this.current(epoch) && revision === this.revision(bvid) && !this.#operations.has(bvid);
  }
  private async mid(force = false): Promise<string> {
    const visible = displayedViewerMid();
    if (!force && visible && this.#displayContext && visible !== this.#displayContext.mid) this.invalidateContext();
    if (force || Date.now() - this.#midCheckedAt > CACHE_MS) this.#midPromise = null;
    if (!this.#midPromise) {
      const promise = this.api.getViewerMid(this.#generation.signal, force);
      this.#midPromise = promise; this.#midCheckedAt = Date.now();
      void promise.catch(() => { if (this.#midPromise === promise) this.#midPromise = null; });
    }
    return this.#midPromise;
  }
  private async context(choose: boolean, epoch: number): Promise<Context> {
    const visible = displayedViewerMid();
    if (this.#displayContext && (!visible || visible === this.#displayContext.mid)) {
      if (this.#displayContext.folder || !choose) return this.#displayContext;
    }
    const mid = await this.mid();
    if (!this.current(epoch)) throw new BiliApiError("页面已切换", "cancelled");
    let folder = await this.settings.getFolder(mid);
    if (!this.current(epoch)) throw new BiliApiError("页面已切换", "cancelled");
    if (!folder && choose) folder = await this.openFolderPicker(mid, epoch, true);
    if (!this.current(epoch)) throw new BiliApiError("页面已切换", "cancelled");
    this.#displayContext = { mid, folder }; return this.#displayContext;
  }
  async openFolderPicker(knownMid?: string, epoch = this.#epoch, preserveOperation = false): Promise<QuickFolder | null> {
    const mid = knownMid ?? await this.mid(true);
    if (!this.current(epoch)) return null;
    const folders = await this.api.getFolders(mid, undefined, this.#generation.signal);
    if (!this.current(epoch)) return null;
    if (!folders.length) { this.announce("你的B站账号还没有收藏夹"); return null; }
    const selected = await this.ui.chooseFolder(folders);
    if (!selected || !this.current(epoch)) return null;
    if (await this.mid(true) !== mid || !this.current(epoch)) return null;
    const folder = { id: selected.id, title: selected.title };
    if (!preserveOperation) this.invalidateContext();
    this.#ownFolderChanges.set(mid, JSON.stringify(folder));
    await this.settings.setFolder(mid, folder);
    if (preserveOperation && !this.current(epoch)) return null;
    if (!preserveOperation) {
      this.#displayContext = { mid, folder };
      void this.refreshSubscribed();
    }
    return folder;
  }
  invalidateContext(): void {
    this.#displayContext = null; this.#generation.abort("context changed");
    this.ui.cancelFolderPicker?.(); this.#generation = new AbortController(); this.#epoch += 1;
    this.#midPromise = null; this.#midCheckedAt = 0; this.#verifiedIdentity = false;
    this.#stateLoads.clear(); this.#operations.clear(); this.#entries.clear(); this.#errorAt.clear();
    for (const bvid of this.#subscribers.keys()) { this.advance(bvid); for (const fn of this.#subscribers.get(bvid)!) fn(this.snapshot(bvid)); }
  }
  async refreshOnFocus(): Promise<void> {
    const visible = displayedViewerMid();
    if (visible && this.#displayContext && visible !== this.#displayContext.mid) {
      this.invalidateContext(); await this.prepareContext();
    }
    await this.sync.resume?.();
    if (Date.now() - this.#lastFocusRefresh < CACHE_MS) return;
    this.#lastFocusRefresh = Date.now();
    await Promise.all([...this.#subscribers.keys()].map(bvid => {
      const state = this.snapshot(bvid);
      return this.#operations.has(bvid) || Date.now() - (state.checkedAt ?? 0) < CACHE_MS
        ? Promise.resolve(state) : this.load(bvid, "high", true);
    }));
  }
  async refreshSubscribed(): Promise<void> {
    await Promise.all([...this.#subscribers.keys()].map(bvid => this.load(bvid, "high", true)));
  }
  private async aid(bvid: string, epoch: number): Promise<number> {
    const cached = this.#aidCache.get(bvid); if (cached) return cached;
    const aid = await this.api.getAid(bvid, this.#generation.signal);
    if (!this.current(epoch)) throw new BiliApiError("页面已切换", "cancelled");
    this.#aidCache.set(bvid, aid);
    if (this.#aidCache.size > 300) this.#aidCache.delete(this.#aidCache.keys().next().value!);
    return aid;
  }
  async load(bvid: string, priority: "high" | "normal" = "normal", force = false): Promise<FavoriteSnapshot> {
    // A fresh page cache must not bypass recovery of a disconnected relay.
    await this.sync.resume?.();
    const before = this.snapshot(bvid);
    if (this.#operations.has(bvid)) return before;
    if (!force && this.#entries.has(bvid) && (before.confirmedActive !== null && Date.now() - (before.checkedAt ?? 0) < CACHE_MS
      || before.status === "error" && Date.now() - (this.#errorAt.get(bvid) ?? 0) < 5_000)) return before;
    if (priority === "normal" && this.#queue.pending >= 100) return before;
    const pending = this.#stateLoads.get(bvid);
    if (pending) { if (priority === "high") pending.promote(); return pending.promise; }
    const epoch = this.#epoch, revision = this.revision(bvid);
    const valid = () => this.readCurrent(epoch, revision, bvid);
    const handle = this.#queue.add(async () => {
      let context: Context | null = null;
      try {
        if (!valid()) return this.snapshot(bvid);
        context = await this.context(false, epoch);
        if (!valid()) return this.snapshot(bvid);
        if (!context.folder) return this.publish(bvid, { ...INITIAL_SNAPSHOT });
        const { mid, folder } = context;
        const scope = { mid, folderId: folder.id, bvid };
        const shared = !force ? await this.sync.read(scope) : null;
        if (!valid()) return this.snapshot(bvid);
        if (shared) {
          this.#documentMutations.add(favoriteKey(scope));
          return this.publish(bvid, { status: shared.active ? "active" : "inactive", active: shared.active,
            configured: true, mid, folderId: folder.id, folderTitle: folder.title, checkedAt: shared.checkedAt });
        }
        if (!force && this.evidence(bvid, context)) return this.publish(bvid, { status: "active", active: true,
          configured: true, mid, folderId: folder.id, folderTitle: folder.title, checkedAt: Date.now() });
        this.publish(bvid, { ...before, status: "loading", desiredActive: null, configured: true, mid, folderId: folder.id, folderTitle: folder.title });
        const aid = await this.aid(bvid, epoch);
        if (!valid()) return this.snapshot(bvid);
        const active = await this.api.getFolderState(mid, aid, folder.id, this.#generation.signal);
        if (!valid()) return this.snapshot(bvid);
        return this.publish(bvid, { status: active ? "active" : "inactive", active, configured: true, mid,
          folderId: folder.id, folderTitle: folder.title, checkedAt: Date.now() });
      } catch (error) {
        if (!valid()) return this.snapshot(bvid);
        if (context?.folder && error instanceof BiliApiError && error.kind === "folder-missing") await this.clearMissingFolder(context.mid, context.folder, epoch);
        if (!valid()) return this.snapshot(bvid);
        this.#errorAt.set(bvid, Date.now());
        return this.publish(bvid, { ...this.snapshot(bvid), status: "error", desiredActive: null,
          message: error instanceof Error ? error.message : "暂时无法读取收藏状态" });
      } finally { if (this.#stateLoads.get(bvid) === handle) this.#stateLoads.delete(bvid); }
    }, priority);
    this.#stateLoads.set(bvid, handle); return handle.promise;
  }
  private async clearMissingFolder(mid: string, folder: QuickFolder, epoch: number): Promise<void> {
    if (!this.current(epoch)) return;
    const saved = await this.settings.getFolder(mid);
    if (!this.current(epoch) || saved?.id !== folder.id) return;
    this.#ownFolderChanges.set(mid, "null"); await this.settings.clearFolder(mid);
    if (!this.current(epoch)) return;
    this.invalidateContext(); this.announce("快捷收藏夹已失效，请重新选择");
  }
  private announce(message: string, duration = 3200): number {
    const token = ++this.#noticeVersion; this.ui.showNotice(message, duration); return token;
  }
  private operationNotice(op: Operation, message: string, duration = 2000): void {
    if (this.current(op.epoch) && op.notice === this.#noticeVersion) this.ui.showNotice(message, duration);
  }
  async toggle(bvid: string, intent?: boolean): Promise<FavoriteSnapshot> {
    const pending = this.#operations.get(bvid);
    if (pending) {
      if (intent !== undefined) {
        pending.target = intent; this.advance(bvid);
        this.publish(bvid, { ...this.snapshot(bvid), status: "mutating", desiredActive: intent });
        pending.notice = this.announce(intent ? "已提交收藏" : "已提交取消", 1200);
      }
      return pending.promise!;
    }
    const before = this.snapshot(bvid);
    const target = intent ?? !before.active;
    const op: Operation = { epoch: this.#epoch, target, notice: 0 };
    this.#operations.set(bvid, op); this.advance(bvid);
    this.publish(bvid, { ...before, status: "mutating", desiredActive: target });
    op.notice = this.announce(target ? "已提交收藏" : "已提交取消", 1200);
    op.promise = this.runOperation(bvid, op, before).finally(() => {
      if (this.#operations.get(bvid) === op) this.#operations.delete(bvid);
    });
    return op.promise;
  }
  private async runOperation(bvid: string, op: Operation, before: FavoriteSnapshot): Promise<FavoriteSnapshot> {
    let context: Context | null = null;
    let confirmed = before.confirmedActive;
    let checkedAt = before.checkedAt;
    const visibleHere = () => this.current(op.epoch) && this.#operations.get(bvid) === op;
    let metadata: SnapshotInput = before;
    try {
      // Missing native identity is ambiguous. Resolve it once, not on every click.
      if (!displayedViewerMid() && !this.#verifiedIdentity) {
        const verifiedMid = await this.api.getViewerMid(this.#generation.signal, true);
        if (!visibleHere()) return this.snapshot(bvid);
        if (this.#displayContext && this.#displayContext.mid !== verifiedMid) {
          this.invalidateContext(); this.announce("账号已变化，请重新操作"); return this.snapshot(bvid);
        }
        this.#midPromise = Promise.resolve(verifiedMid); this.#midCheckedAt = Date.now(); this.#verifiedIdentity = true;
      }
      context = await this.context(true, op.epoch);
      if (!visibleHere()) return this.snapshot(bvid);
      if (!context.folder) {
        this.operationNotice(op, "已取消操作");
        return this.publish(bvid, { ...before, desiredActive: null });
      }
      const { mid, folder } = context;
      if (before.mid && (before.mid !== mid || before.folderId !== folder.id)) { confirmed = null; checkedAt = undefined; }
      metadata = { ...before, configured: true, mid, folderId: folder.id, folderTitle: folder.title };
      const aid = await this.aid(bvid, op.epoch);
      // Local identity/folder checks only. No per-click nav or state GET.
      const selected = await this.settings.getFolder(mid);
      if (!visibleHere()) return this.snapshot(bvid);
      const visibleMid = displayedViewerMid();
      if ((visibleMid && visibleMid !== mid) || selected?.id !== folder.id) {
        this.invalidateContext(); this.announce("账号或收藏夹已变化，本次操作已取消，请重新操作");
        return this.snapshot(bvid);
      }
      while (visibleHere()) {
        const desired = op.target;
        // Only a known successful confirmation may collapse a reversed click.
        if (confirmed !== desired) {
          try {
            // A submitted write survives route/focus changes; its result belongs
            // to the captured account/folder, never the new page's identity.
            await this.api.setFolderState(aid, folder.id, desired);
            confirmed = desired; checkedAt = Date.now();
          } catch (error) {
            if (error instanceof BiliApiError && error.kind === "transport") {
              try { confirmed = await this.api.getFolderState(mid, aid, folder.id); checkedAt = Date.now(); }
              catch { confirmed = null; checkedAt = undefined; }
              if (confirmed !== desired) {
                if (!visibleHere()) return this.snapshot(bvid);
                this.operationNotice(op, confirmed === null ? "结果未确认，请稍后查看收藏夹" : "收藏状态没有改变，请稍后重试", 3200);
                return this.publish(bvid, { ...metadata, status: "error", confirmedActive: confirmed, desiredActive: null,
                  checkedAt, message: confirmed === null ? "结果未确认" : "B站未确认本次操作" });
              }
            } else throw error;
          }
          const record: ConfirmedFavorite = { mid, folderId: folder.id, bvid, active: confirmed!, checkedAt: checkedAt! };
          this.#documentMutations.add(favoriteKey(record));
          // The relay is optional and never blocks the UI or the next intent.
          void this.sync.confirm(record);
        }
        if (!visibleHere()) return this.snapshot(bvid);
        this.advance(bvid);
        if (op.target !== confirmed) {
          this.publish(bvid, { ...metadata, status: "mutating", confirmedActive: confirmed, desiredActive: op.target, checkedAt });
          continue;
        }
        const result = this.publish(bvid, { ...metadata, status: confirmed ? "active" : "inactive",
          confirmedActive: confirmed, desiredActive: null, checkedAt, message: undefined });
        this.operationNotice(op, confirmed ? "已收藏" : "已取消收藏"); return result;
      }
      return this.snapshot(bvid);
    } catch (error) {
      if (!visibleHere()) return this.snapshot(bvid);
      const message = error instanceof Error ? error.message : "收藏操作失败";
      this.operationNotice(op, message, 3200);
      if (context?.folder && error instanceof BiliApiError && error.kind === "folder-missing") {
        await this.clearMissingFolder(context.mid, context.folder, op.epoch); return this.snapshot(bvid);
      }
      return this.publish(bvid, { ...metadata, status: "error", confirmedActive: confirmed,
        desiredActive: null, checkedAt, message });
    }
  }
  private receiveConfirmed(record: ConfirmedFavorite): void {
    const context = this.#displayContext;
    if (!context?.folder || context.mid !== record.mid || context.folder.id !== record.folderId) return;
    if ((this.#entries.get(record.bvid)?.checkedAt ?? 0) > record.checkedAt) return;
    this.#documentMutations.add(favoriteKey(record));
    if (this.#operations.has(record.bvid)) return;
    this.advance(record.bvid);
    this.publish(record.bvid, { status: record.active ? "active" : "inactive", active: record.active,
      confirmedActive: record.active, desiredActive: null, configured: true, mid: record.mid,
      folderId: record.folderId, folderTitle: context.folder.title, checkedAt: record.checkedAt });
  }
  async getExtensionStatus(playbackEnabled: boolean): Promise<ExtensionStatus> {
    try {
      const mid = await this.mid(true), folder = await this.settings.getFolder(mid);
      return { version: EXTENSION_VERSION, supportedPage: true, signedIn: true, accountStatus: "signed-in", folder, playbackEnabled, playbackRate: DEFAULT_PLAYBACK_RATE };
    } catch (error) {
      const signedOut = error instanceof BiliApiError && error.kind === "auth";
      return { version: EXTENSION_VERSION, supportedPage: true, signedIn: false, accountStatus: signedOut ? "signed-out" : "error", folder: null, playbackEnabled, playbackRate: DEFAULT_PLAYBACK_RATE };
    }
  }
  resetRoute(): void { this.#allowFolderEvidence = false; this.invalidateContext(); }
  isOwnFolderChange(mid: string, value: unknown): boolean {
    if (this.#ownFolderChanges.get(mid) !== JSON.stringify(value)) return false;
    this.#ownFolderChanges.delete(mid); return true;
  }
}
