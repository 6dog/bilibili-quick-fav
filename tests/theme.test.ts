import { afterEach, describe, expect, it, vi } from "vitest";
import { ThemeController, startThemeSync, themeStylesheet } from "../src/content/theme";
import { SettingsRepository, THEME_KEY } from "../src/shared/settings";

let cleanup = () => {};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.head.innerHTML = "";
  document.documentElement.className = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function media(dark = false) {
  const target = new EventTarget();
  const query = Object.assign(target, { matches: dark }) as unknown as MediaQueryList;
  return { query, change(value: boolean) {
    Object.defineProperty(query, "matches", { value, configurable: true });
    target.dispatchEvent(new Event("change"));
  } };
}

function link(href = "https://s1.hdslb.com/bfs/seed/jinkela/short/bili-theme/light.css") {
  const node = document.createElement("link");
  node.id = "__css-map__";
  node.rel = "stylesheet";
  node.href = href;
  document.head.append(node);
  return node;
}

const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

describe("native theme synchronization", () => {
  it("reloads once after a system change, after applying the theme, with no initial-load loop", async () => {
    vi.useFakeTimers();
    const m = media(false);
    const css = link();
    const reload = vi.fn(() => { expect(css.href).toContain("/dark.css"); });
    const c = new ThemeController(m.query, reload);
    cleanup = () => c.destroy();
    c.setEnabled(true);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(reload).not.toHaveBeenCalled();
    m.change(true);
    m.change(true);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(499);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(1);
    c.destroy();
    const nextDocument = new ThemeController(m.query, reload);
    cleanup = () => nextDocument.destroy();
    nextDocument.setEnabled(true);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending refresh when disabled or when the system quickly returns to its original theme", async () => {
    vi.useFakeTimers();
    const m = media(false);
    const reload = vi.fn();
    const c = new ThemeController(m.query, reload);
    cleanup = () => c.destroy();
    c.setEnabled(true);
    m.change(true);
    m.change(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(reload).not.toHaveBeenCalled();
    m.change(true);
    c.setEnabled(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(reload).not.toHaveBeenCalled();
  });

  it("still refreshes when the site changes its DOM before the system event, but not for a manual theme override", async () => {
    vi.useFakeTimers();
    const m = media(false);
    const reload = vi.fn();
    const c = new ThemeController(m.query, reload);
    cleanup = () => c.destroy();
    c.setEnabled(true);
    document.dispatchEvent(new CustomEvent("biliThemeChange", { detail: { theme: "dark" } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(reload).not.toHaveBeenCalled();
    Object.defineProperty(m.query, "matches", { value: true, configurable: true });
    document.documentElement.classList.add("bili_dark");
    await settle();
    m.change(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("refreshes once on returning to a tab that missed a system change", async () => {
    vi.useFakeTimers();
    const m = media(false);
    const reload = vi.fn();
    const c = new ThemeController(m.query, reload);
    cleanup = () => c.destroy();
    c.setEnabled(true);
    Object.defineProperty(m.query, "matches", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(500);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("preserves the site's asset family, combined assets and URL suffix", () => {
    expect(themeStylesheet("https://s1.hdslb.com/laputa-css/light_all.css?v=1#x", "dark")).toBe("https://s1.hdslb.com/laputa-css/dark_all.css?v=1#x");
    expect(themeStylesheet("https://s1.hdslb.com/bili-theme/light_u.css", "dark")).toContain("light_u.css");
  });

  it.each([true, false])("applies initial system dark=%s, and responds in both directions without touching the player", async dark => {
    const m = media(dark);
    const css = link();
    const video = document.createElement("video");
    video.playbackRate = 2;
    document.body.append(video);
    const c = new ThemeController(m.query);
    cleanup = () => { c.destroy(); video.remove(); };
    c.setEnabled(true);
    expect(css.href).toContain(dark ? "/dark.css" : "/light.css");
    m.change(!dark);
    await settle();
    expect(document.documentElement.classList.contains("bili_dark")).toBe(!dark);
    expect(css.href).toContain(dark ? "/light.css" : "/dark.css");
    expect(video.isConnected).toBe(true);
    expect(video.playbackRate).toBe(2);
  });

  it("corrects delayed and replaced native resources and manual overrides, then settles", async () => {
    const m = media(true);
    const c = new ThemeController(m.query);
    cleanup = () => c.destroy();
    const changed = vi.fn();
    document.addEventListener("biliThemeChange", changed);
    cleanup = () => { c.destroy(); document.removeEventListener("biliThemeChange", changed); };
    c.setEnabled(true);
    const css = link();
    await settle();
    expect(css.href).toContain("/dark.css");
    css.remove();
    const replacement = link("https://s1.hdslb.com/bfs/static/jinkela/long/laputa-css/light.css");
    document.documentElement.classList.remove("bili_dark");
    document.dispatchEvent(new CustomEvent("biliThemeChange", { detail: { theme: "light" } }));
    await settle();
    expect(replacement.href).toContain("laputa-css/dark.css");
    expect(document.documentElement.classList.contains("bili_dark")).toBe(true);
    const count = changed.mock.calls.length;
    await settle();
    expect(changed).toHaveBeenCalledTimes(count);
    expect(count).toBeLessThan(8);
  });

  it("keeps the current appearance on disable and lets the site and system change independently", async () => {
    const m = media(true);
    const css = link();
    const c = new ThemeController(m.query);
    cleanup = () => c.destroy();
    c.setEnabled(true);
    c.setEnabled(false);
    expect(css.href).toContain("/dark.css");
    m.change(false);
    await settle();
    expect(css.href).toContain("/dark.css");
    css.href = css.href.replace("dark.css", "light.css");
    document.documentElement.classList.remove("bili_dark");
    document.dispatchEvent(new CustomEvent("biliThemeChange", { detail: { theme: "light" } }));
    await settle();
    expect(css.href).toContain("/light.css");
    expect(document.documentElement.classList.contains("bili_dark")).toBe(false);
    c.setEnabled(true);
    m.change(true);
    expect(css.href).toContain("/dark.css");
  });

  it("recalibrates on visibility restore and ignores blocked preference writes", () => {
    const m = media(false);
    const css = link();
    const c = new ThemeController(m.query);
    cleanup = () => c.destroy();
    vi.spyOn(document, "cookie", "set").mockImplementation(() => { throw new Error("blocked"); });
    c.setEnabled(true);
    Object.defineProperty(m.query, "matches", { value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(css.href).toContain("/dark.css");
  });

  it("toggles the optional native filter without nesting comments", async () => {
    const m = media(true);
    const c = new ThemeController(m.query);
    cleanup = () => c.destroy();
    c.setEnabled(true);
    const filter = document.createElement("style");
    filter.id = "__css-map-filter__";
    filter.textContent = "/*.example { color: red; }*/";
    document.head.append(filter);
    await settle();
    expect(filter.textContent).toBe(".example { color: red; }");
    m.change(false);
    await settle();
    expect(filter.textContent).toBe("/*.example { color: red; }*/");
  });

  it("applies settings from another tab and unregisters storage listeners on cleanup", async () => {
    const m = media(true);
    vi.stubGlobal("matchMedia", () => m.query);
    const callbacks = new Set<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>();
    vi.stubGlobal("chrome", { storage: { onChanged: {
      addListener: (fn: typeof callbacks extends Set<infer T> ? T : never) => callbacks.add(fn),
      removeListener: (fn: typeof callbacks extends Set<infer T> ? T : never) => callbacks.delete(fn),
    } } });
    const css = link();
    const repo = new SettingsRepository();
    vi.spyOn(repo, "load").mockResolvedValue({ schemaVersion: 1, foldersByMid: {}, playbackEnabled: true, themeFollowSystem: false, blockAutoNext: true });
    cleanup = await startThemeSync(repo);
    expect(css.href).toContain("/light.css");
    for (const fn of callbacks) fn({ [THEME_KEY]: { newValue: true } }, "local");
    expect(css.href).toContain("/dark.css");
    for (const fn of callbacks) fn({ [THEME_KEY]: { newValue: false } }, "local");
    m.change(false);
    expect(css.href).toContain("/dark.css");
    cleanup();
    expect(callbacks.size).toBe(0);
  });
});

describe('native startup work',()=>{
 it('does not dispatch redundant theme events during startup or visibility restore',()=>{
  const m=media(false);link();const changed=vi.fn();document.addEventListener('biliThemeChange',changed);
  const controller=new ThemeController(m.query);cleanup=()=>{controller.destroy();document.removeEventListener('biliThemeChange',changed);};
  controller.setEnabled(true);document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('pageshow'));expect(changed).not.toHaveBeenCalled();
  m.change(true);expect(changed).toHaveBeenCalledTimes(1);
 });
});
