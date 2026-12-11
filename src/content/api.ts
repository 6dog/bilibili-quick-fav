import { displayedViewerMid, cachedViewerMid, rememberViewerMid, waitForDisplayedViewer } from "./displayed-viewer";
import { aidFromBvid } from "../shared/bvid";
import type { BiliFolder } from "../shared/types";

const API_ROOT = "https://api.bilibili.com";
const API_TIMEOUT_MS = 8_000;

interface ApiEnvelope<T> {
  code: number;
  message?: string;
  data?: T;
}

export class BiliApiError extends Error {
  constructor(
    message: string,
    readonly kind: "transport" | "response" | "auth" | "invalid" | "folder-missing" | "cancelled" | "rate-limit",
    readonly code?: number,
  ) {
    super(message);
  }
}

function asEnvelope<T>(value: unknown): ApiEnvelope<T> {
  if (!value || typeof value !== "object" || typeof (value as { code?: unknown }).code !== "number") {
    throw new BiliApiError("B站接口返回了无法识别的数据", "invalid");
  }
  return value as ApiEnvelope<T>;
}

async function request<T>(path: string, init: RequestInit = {}, parentSignal?: AbortSignal): Promise<T> {
  if (!path.startsWith("/x/")) throw new BiliApiError("拒绝未知接口", "invalid");
  if (parentSignal?.aborted) throw new BiliApiError("请求已取消", "cancelled");
  const controller = new AbortController();
  const abortFromParent = () => controller.abort(parentSignal?.reason);
  parentSignal?.addEventListener("abort", abortFromParent, { once: true });
  const timeout = window.setTimeout(() => controller.abort("timeout"), API_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_ROOT}${path}`, {
      credentials: "include",
      ...init,
      signal: controller.signal,
    });
    if (response.status === 412 || response.status === 429) {
      throw new BiliApiError("B站暂时限制了请求，请稍后重试", "rate-limit", response.status);
    }
    if (!response.ok) {
      throw new BiliApiError(`HTTP ${response.status}`, "transport", response.status);
    }
    const envelope = asEnvelope<T>(await response.json());
    if ([-412, -509, -352, -799].includes(envelope.code)) {
      throw new BiliApiError("B站暂时限制了请求，请稍后重试", "rate-limit", envelope.code);
    }
    if (envelope.code !== 0) {
      const kind = envelope.code === -101 ? "auth" : "response";
      throw new BiliApiError(envelope.message || `B站接口错误 ${envelope.code}`, kind, envelope.code);
    }
    if (envelope.data === undefined) throw new BiliApiError("B站接口缺少数据", "invalid");
    return envelope.data;
  } catch (error) {
    if (error instanceof BiliApiError) throw error;
    if (controller.signal.aborted) {
      throw new BiliApiError(parentSignal?.aborted ? "请求已取消" : "请求超时", parentSignal?.aborted ? "cancelled" : "transport");
    }
    throw new BiliApiError("网络请求失败", "transport");
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener("abort", abortFromParent);
  }
}

function readCsrf(): string {
  const match = document.cookie.match(/(?:^|;\s*)bili_jct=([^;]+)/);
  if (!match?.[1]) throw new BiliApiError("未找到登录凭据，请刷新页面或重新登录", "auth");
  return decodeURIComponent(match[1]);
}

export function favoriteMutationBody(aid: number, folderId: string, active: boolean, csrf: string): URLSearchParams {
  if (!Number.isSafeInteger(aid) || aid <= 0 || !/^[1-9]\d{0,19}$/.test(folderId)) {
    throw new BiliApiError("收藏夹或视频编号无效，请重新选择收藏夹", "invalid");
  }
  const body = new URLSearchParams({ rid: String(aid), type: "2", csrf });
  body.set(active ? "add_media_ids" : "del_media_ids", folderId);
  return body;
}

export class BiliApi {
  async getViewerMid(signal?: AbortSignal, fresh = false): Promise<string> {
    if (signal?.aborted) throw new BiliApiError("请求已取消", "cancelled");
    if (!fresh) {
      const immediate = displayedViewerMid();
      if (immediate) { await rememberViewerMid(immediate); return immediate; }
      const cached = await cachedViewerMid();
      if (signal?.aborted) throw new BiliApiError("请求已取消", "cancelled");
      if (cached) return cached;
      try {
        const displayed = await waitForDisplayedViewer(signal);
        if (displayed) { await rememberViewerMid(displayed); return displayed; }
      } catch {
        throw new BiliApiError("请求已取消", "cancelled");
      }
    }
    const data = await request<{ mid?: number }>("/x/web-interface/nav", {}, signal);
    if (!Number.isFinite(data.mid) || Number(data.mid) <= 0) {
      throw new BiliApiError("尚未登录B站", "auth");
    }
    const mid = String(data.mid);
    await rememberViewerMid(mid);
    return mid;
  }

  async getAid(bvid: string, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) throw new BiliApiError("请求已取消", "cancelled");
    const local = aidFromBvid(bvid);
    if (local !== null) return local;
    const data = await request<{ aid?: number }>(
      `/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
      {},
      signal,
    );
    if (!Number.isFinite(data.aid) || Number(data.aid) <= 0) {
      throw new BiliApiError("无法识别视频编号", "invalid");
    }
    return Number(data.aid);
  }

  // Use the paginated endpoint, not list-all shared by the site's sidebar.
  // Stop as soon as the selected folder is found when checking one video.
  private async readFolders(mid: string, aid?: number, signal?: AbortSignal, targetId?: string): Promise<BiliFolder[]> {
    const folders: BiliFolder[] = [];
    for (let page = 1; page <= 50; page += 1) {
      const query = new URLSearchParams({ up_mid: mid, pn: String(page), ps: "20" });
      if (aid) { query.set("type", "2"); query.set("rid", String(aid)); }
      const data = await request<{ list?: unknown[]; count?: number; has_more?: boolean }>(
        `/x/v3/fav/folder/created/list?${query}`, {}, signal,
      );
      if (!Array.isArray(data.list) || !Number.isInteger(data.count) || data.count! < 0) {
        throw new BiliApiError("收藏夹列表无效", "invalid");
      }
      for (const item of data.list) {
        if (!item || typeof item !== "object") throw new BiliApiError("收藏夹数据无效", "invalid");
        const row = item as Record<string, unknown>;
        if (!/^\d+$/.test(String(row.id)) || Number(row.id) <= 0 || typeof row.title !== "string") {
          throw new BiliApiError("收藏夹数据无效", "invalid");
        }
        if (aid && ![0, 1, "0", "1"].includes(row.fav_state as string | number)) {
          throw new BiliApiError("无法确认收藏状态", "invalid");
        }
        folders.push({ id: String(row.id), title: row.title, favorite: Number(row.fav_state) === 1,
          mediaCount: Number.isFinite(Number(row.media_count)) ? Number(row.media_count) : 0 });
      }
      if (targetId && folders.some((folder) => folder.id === targetId)) return folders;
      if (folders.length >= data.count! && !data.has_more) return folders;
      if (data.list.length === 0) throw new BiliApiError("收藏夹列表不完整，请稍后再试", "invalid");
    }
    throw new BiliApiError("收藏夹列表过长，请稍后再试", "invalid");
  }

  async getFolders(mid: string, aid?: number, signal?: AbortSignal): Promise<BiliFolder[]> {
    return this.readFolders(mid, aid, signal);
  }

  async getFolderState(mid: string, aid: number, folderId: string, signal?: AbortSignal): Promise<boolean> {
    const folders = await this.readFolders(mid, aid, signal, folderId);
    const folder = folders.find((item) => item.id === folderId);
    if (!folder) throw new BiliApiError("快捷收藏夹不存在或已被删除", "folder-missing");
    return folder.favorite;
  }

  async setFolderState(aid: number, folderId: string, active: boolean, signal?: AbortSignal): Promise<void> {
    const csrf = readCsrf();
    const body = favoriteMutationBody(aid, folderId, active, csrf);
    await request<unknown>(
      "/x/v3/fav/resource/deal",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
      signal,
    );
  }
}
