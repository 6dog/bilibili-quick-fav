// Extension-wide budget. Only timing data is persisted, never account or video data.
export const REQUEST_BUDGET_KEY = "qfav.request-budget.v1";
export const REQUEST_INTERVAL_MS = 2_000;
export const REQUEST_COOLDOWN_MS = 30 * 60_000;
export type BudgetAction = "acquire" | "block";
export interface BudgetState { nextAt: number; blockedUntil: number }
export interface BudgetReply { allowed: boolean; retryAt: number; blocked: boolean }
export interface BudgetStore {
  read(): Promise<Partial<BudgetState>>;
  write(state: BudgetState): Promise<void>;
}

export class RequestBudget {
  #tail: Promise<unknown> = Promise.resolve();
  constructor(readonly store: BudgetStore, readonly now = Date.now) {}

  handle(action: BudgetAction): Promise<BudgetReply> {
    const operation = this.#tail.then(async () => {
      const saved = await this.store.read();
      const now = this.now();
      const state = {
        nextAt: Number.isFinite(saved.nextAt) ? saved.nextAt! : 0,
        blockedUntil: Number.isFinite(saved.blockedUntil) ? saved.blockedUntil! : 0,
      };
      if (action === "block") {
        state.blockedUntil = Math.max(state.blockedUntil, now + REQUEST_COOLDOWN_MS);
        await this.store.write(state);
      }
      if (now < state.blockedUntil) return { allowed: false, retryAt: state.blockedUntil, blocked: true };
      if (now < state.nextAt) return { allowed: false, retryAt: state.nextAt, blocked: false };
      state.nextAt = now + REQUEST_INTERVAL_MS;
      await this.store.write(state);
      return { allowed: true, retryAt: now, blocked: false };
    });
    this.#tail = operation.catch(() => undefined);
    return operation;
  }
}
