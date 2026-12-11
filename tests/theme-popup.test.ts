import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { THEME_KEY } from "../src/shared/settings";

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
