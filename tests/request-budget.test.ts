import { describe, expect, it } from "vitest";
import { RequestBudget, REQUEST_COOLDOWN_MS, REQUEST_INTERVAL_MS, type BudgetState } from "../src/shared/request-budget";

function fixture() {
  let time = 100_000;
  let value: Partial<BudgetState> = {};
  const store = { read: async () => ({ ...value }), write: async (next: BudgetState) => { value = { ...next }; } };
  return { store, now: () => time, advance: (ms: number) => { time += ms; } };
}

describe("extension-wide request budget", () => {
  it("admits only one of 20 simultaneous tabs, without reserving future bursts", async () => {
    const f = fixture();
    const budget = new RequestBudget(f.store, f.now);
    const replies = await Promise.all(Array.from({ length: 20 }, () => budget.handle("acquire")));
    expect(replies.filter((r) => r.allowed)).toHaveLength(1);
    f.advance(REQUEST_INTERVAL_MS);
    expect((await budget.handle("acquire")).allowed).toBe(true);
    expect((await budget.handle("acquire")).allowed).toBe(false);
  });

  it("persists the cooldown across worker restarts and allows no requests for 30 minutes", async () => {
    const f = fixture();
    await new RequestBudget(f.store, f.now).handle("block");
    const restarted = new RequestBudget(f.store, f.now);
    expect(await restarted.handle("acquire")).toMatchObject({ allowed: false, blocked: true });
    f.advance(REQUEST_COOLDOWN_MS - 1);
    expect((await restarted.handle("acquire")).allowed).toBe(false);
    f.advance(1);
    expect((await restarted.handle("acquire")).allowed).toBe(true);
  });

  it("retains spacing across a worker restart too", async () => {
    const f = fixture();
    await new RequestBudget(f.store, f.now).handle("acquire");
    expect((await new RequestBudget(f.store, f.now).handle("acquire")).allowed).toBe(false);
  });

  it("fails closed on storage failure and recovers the queue", async () => {
    const f = fixture();
    let fail = true;
    const budget = new RequestBudget({ ...f.store, read: async () => { if (fail) throw new Error("storage"); return f.store.read(); } }, f.now);
    await expect(budget.handle("acquire")).rejects.toThrow("storage");
    fail = false;
    expect((await budget.handle("acquire")).allowed).toBe(true);
  });
});
