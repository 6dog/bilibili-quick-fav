import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { AUTO_NEXT_KEY, PLAYBACK_KEY, THEME_KEY } from "../src/shared/settings";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); document.body.innerHTML = ""; });

it("keeps theme settings usable off-site and rolls back a failed save", async () => {
  document.body.innerHTML = readFileSync("src/popup/index.html", "utf8");
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal("matchMedia", () => media);
  const set = vi.fn().mockRejectedValue(new Error("storage failed"));
  vi.stubGlobal("chrome", {
    storage: { local: { get: async () => ({ [THEME_KEY]: true }), set }, onChanged: { addListener: vi.fn() } },
    tabs: { query: async () => [] },
  });
  await import("../src/popup/main");
  for (let i = 0; i < 8; i++) await Promise.resolve();
  const toggle = document.querySelector<HTMLInputElement>("#theme-follow-system")!;
  expect(toggle.disabled).toBe(false);
  expect(toggle.checked).toBe(true);
  expect(document.querySelector("#system-theme")?.textContent).toBe("当前系统：深色");
  toggle.checked = false;
  toggle.dispatchEvent(new Event("change"));
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(set).toHaveBeenCalledWith({ [THEME_KEY]: false });
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
  expect(document.querySelector("#message")?.textContent).toBe("主题设置保存失败，请重试");
});

it("keeps auto-next settings usable off-site, synchronizes changes and rolls back failed saves", async () => {
  document.body.innerHTML = readFileSync("src/popup/index.html", "utf8");
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  const set = vi.fn().mockRejectedValue(new Error("storage failed"));
  const listeners: ((changes: Record<string, {newValue: unknown}>, area: string) => void)[] = [];
  vi.stubGlobal("chrome", {
    storage: { local: { get: async () => ({}), set }, onChanged: { addListener: (fn: typeof listeners[number]) => listeners.push(fn) } },
    tabs: { query: async () => [] },
  });
  await import("../src/popup/main");
  for (let i=0;i<8;i++) await Promise.resolve();
  const toggle = document.querySelector<HTMLInputElement>("#block-auto-next")!;
  expect(toggle.disabled).toBe(false);
  expect(toggle.checked).toBe(true);
  toggle.checked = false;
  toggle.dispatchEvent(new Event("change"));
  for (let i=0;i<8;i++) await Promise.resolve();
  expect(set).toHaveBeenCalledWith({ [AUTO_NEXT_KEY]: false });
  expect(toggle.checked).toBe(true);
  expect(document.querySelector("#message")?.textContent).toBe("连播设置保存失败，请重试");
  for (const listener of listeners) listener({ [AUTO_NEXT_KEY]: { newValue: false } }, "local");
  expect(toggle.checked).toBe(false);

  const playback = document.querySelector<HTMLInputElement>("#playback-enabled")!;
  expect(playback.disabled).toBe(false);
  expect(playback.checked).toBe(true);
  for (const listener of listeners) listener({ [PLAYBACK_KEY]: { newValue: false } }, "local");
  expect(playback.checked).toBe(false);
});
