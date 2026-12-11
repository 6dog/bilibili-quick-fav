// Short-lived display identity only. Never persisted or used to authorize writes.
export const VIEWER_CACHE_TTL_MS = 15_000;
export class ViewerCache {
  #mid: string | null = null;
  #until = 0;
  constructor(readonly now = Date.now) {}
  read(): string | null { return this.now() < this.#until ? this.#mid : null; }
  remember(mid: unknown): void {
    if (typeof mid !== "string" || !/^[1-9]\d{0,19}$/.test(mid)) return;
    this.#mid = mid;
    this.#until = this.now() + VIEWER_CACHE_TTL_MS;
  }
}
