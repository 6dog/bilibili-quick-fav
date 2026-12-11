import type { BudgetReply } from "../shared/request-budget";

export class RequestBudgetError extends Error {}
const COOLING_MESSAGE = "B站暂时限制了请求，快捷收藏已暂停30分钟；请稍后再试";

export async function acquireRequestSlot(signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (true) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    let reply: BudgetReply;
    try { reply = await chrome.runtime.sendMessage({ type: "QFAV_API_BUDGET", action: "acquire" }); }
    catch { throw new RequestBudgetError("扩展连接已失效，请重新加载扩展并刷新页面"); }
    if (!reply || typeof reply.allowed !== "boolean" || !Number.isFinite(reply.retryAt)) {
      throw new RequestBudgetError("暂时无法安全读取收藏状态，请稍后再试");
    }
    if (reply.blocked) throw new RequestBudgetError(COOLING_MESSAGE);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (reply.allowed) return;
    if (reply.retryAt > deadline || Date.now() >= deadline) throw new RequestBudgetError("快捷收藏请求较多，已暂停本次查询，请稍后再试");
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
      const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, Math.max(50, reply.retryAt - Date.now()));
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
}

export async function pauseRequests(): Promise<void> {
  // Await persistence before releasing the current request so other tabs stop too.
  await chrome.runtime.sendMessage({ type: "QFAV_API_BUDGET", action: "block" });
}
