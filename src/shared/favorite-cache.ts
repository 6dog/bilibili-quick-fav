export interface FavoriteScope { mid: string; folderId: string; bvid: string }
export interface ConfirmedFavorite extends FavoriteScope { active: boolean; checkedAt: number }
export const favoriteKey = (value: FavoriteScope): string => `${value.mid}:${value.folderId}:${value.bvid}`;
export function validFavoriteScope(value: unknown): value is FavoriteScope {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.mid === "string" && /^[1-9]\d{0,19}$/.test(row.mid)
    && typeof row.folderId === "string" && /^[1-9]\d{0,19}$/.test(row.folderId)
    && typeof row.bvid === "string" && /^BV\w{1,40}$/.test(row.bvid);
}
export function validConfirmedFavorite(value: unknown): value is ConfirmedFavorite {
  return validFavoriteScope(value) && typeof (value as ConfirmedFavorite).active === "boolean"
    && Number.isFinite((value as ConfirmedFavorite).checkedAt);
}
// Successful mutations only. Reads cannot overwrite a later write from another tab.
// Bounded session-memory cache. Never written to disk/local settings.
export class FavoriteCache {
  readonly #values = new Map<string, ConfirmedFavorite>();
  constructor(readonly now = Date.now) {}
  read(scope: FavoriteScope): ConfirmedFavorite | null {
    const record = this.#values.get(favoriteKey(scope));
    return record && this.now() - record.checkedAt < 60_000 ? { ...record } : null;
  }
  snapshot(): ConfirmedFavorite[] {
    return [...this.#values.values()].filter(row => this.now() - row.checkedAt < 60_000).map(row => ({ ...row }));
  }
  restore(values: unknown): void {
    if (!Array.isArray(values)) return;
    for (const row of values.slice(-500)) {
      if (!validConfirmedFavorite(row) || row.checkedAt > this.now() || this.now() - row.checkedAt >= 60_000) continue;
      this.#values.set(favoriteKey(row), { ...row });
    }
  }
  remember(value: ConfirmedFavorite): ConfirmedFavorite {
    const record = { ...value, checkedAt: this.now() };
    const key = favoriteKey(record);
    this.#values.delete(key); this.#values.set(key, record);
    if (this.#values.size > 500) this.#values.delete(this.#values.keys().next().value!);
    return { ...record };
  }
}
