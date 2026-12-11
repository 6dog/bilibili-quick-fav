import { SettingsRepository, THEME_KEY } from "../shared/settings";

export type NativeTheme = "dark" | "light";

// Keep the page's own CSS asset family (including laputa-css and *_all.css).
export function themeStylesheet(href: string, theme: NativeTheme): string {
  return href.replace(/\/(?:light|dark)(_all)?\.css(?=[?#]|$)/, `/${theme}$1.css`);
}

export class ThemeController {
  #enabled = false;
  #media: MediaQueryList;
  #persisted: NativeTheme | null = null;
  #dispatching = false;
  #systemTheme: NativeTheme | null = null;
  #pageTheme: NativeTheme | null = null;
  #reloadTimer: ReturnType<typeof setTimeout> | null = null;
  #rootObserver = new MutationObserver(() => this.apply());
  #headObserver = new MutationObserver((records) => {
    if (records.some(record => {
      const target = record.target as Element;
      return target.id === "__css-map__" || target.id === "__css-map-filter__" ||
        [...record.addedNodes].some(node => node instanceof Element &&
          (node.matches("#__css-map__,#__css-map-filter__") || node.querySelector("#__css-map__,#__css-map-filter__")));
    })) this.apply();
  });
  #head: HTMLHeadElement | null = null;

  constructor(
    media = matchMedia("(prefers-color-scheme: dark)"),
    private readonly reload = () => window.location.reload(),
  ) {
    this.#media = media;
  }

  setEnabled(enabled: boolean): void {
    if (this.#enabled === enabled) return;
    this.#enabled = enabled;
    if (!enabled) {
      if (this.#reloadTimer !== null) clearTimeout(this.#reloadTimer);
      this.#reloadTimer = null;
      this.#rootObserver.disconnect();
      this.#headObserver.disconnect();
      this.#head = null;
      this.#media.removeEventListener("change", this.onSystemChange);
      document.removeEventListener("visibilitychange", this.onVisible);
      document.removeEventListener("biliThemeChange", this.onNativeChange);
      window.removeEventListener("pageshow", this.onSystemChange);
      return;
    }
    this.#persisted = null;
    this.#systemTheme = this.#pageTheme = this.#media.matches ? "dark" : "light";
    this.#rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"], childList: true });
    this.#media.addEventListener("change", this.onSystemChange);
    document.addEventListener("visibilitychange", this.onVisible);
    document.addEventListener("biliThemeChange", this.onNativeChange);
    window.addEventListener("pageshow", this.onSystemChange);
    this.apply();
  }

  private apply(forcePreference = false): void {
    if (!this.#enabled) return;
    if (document.head !== this.#head) {
      this.#headObserver.disconnect();
      this.#head = document.head;
      if (this.#head) this.#headObserver.observe(this.#head, {
        childList: true, subtree: true, attributes: true, attributeFilter: ["href", "id"],
      });
    }
    const theme: NativeTheme = this.#media.matches ? "dark" : "light";
    const root = document.documentElement;
    let changed = root.classList.contains("bili_dark") !== this.#media.matches;
    root.classList.toggle("bili_dark", this.#media.matches);
    for (const link of document.querySelectorAll<HTMLLinkElement>("link#__css-map__")) {
      const href = themeStylesheet(link.href, theme);
      if (href !== link.href) { link.href = href; changed = true; }
    }
    // Bilibili enables this optional native filter by unwrapping its comment.
    const filter = document.getElementById("__css-map-filter__");
    if (filter) {
      const text = filter.textContent?.trim() ?? "";
      const commented = text.startsWith("/*") && text.endsWith("*/");
      if (theme === "dark" && commented) { filter.textContent = text.slice(2, -2); changed = true; }
      else if (theme === "light" && text && !commented) { filter.textContent = `/*${text}*/`; changed = true; }
    }
    const preferenceChanged = this.#persisted !== theme || forcePreference || changed;
    if (!preferenceChanged) return;
    // Only write the public theme preference. Never read document.cookie.
    try {
      document.cookie = `theme_style=${theme}; Max-Age=31536000; Domain=.bilibili.com; Path=/; SameSite=Lax; Secure`;
    } catch { /* A blocked preference must not prevent the visual change. */ }
    this.#persisted = theme;
    // Do not wake the site's theme handlers when its appearance is already
    // correct, especially during native app/list startup.
    if (!changed && !forcePreference) return;
    this.#dispatching = true;
    try {
      document.dispatchEvent(new CustomEvent("biliThemeChange", { detail: { theme }, bubbles: true, cancelable: true }));
    } finally { this.#dispatching = false; }
  }

  private syncSystem(forcePreference = false): void {
    if (!this.#enabled) return;
    const theme: NativeTheme = this.#media.matches ? "dark" : "light";
    const changed = this.#systemTheme !== theme;
    this.#systemTheme = theme;
    this.apply(forcePreference);
    if (!changed) return;
    if (this.#reloadTimer !== null) clearTimeout(this.#reloadTimer);
    this.#reloadTimer = null;
    // Coalesce duplicate events and quick reversals. A new document starts with
    // the current theme, so its initial pageshow never schedules another reload.
    if (theme === this.#pageTheme) return;
    this.#reloadTimer = setTimeout(() => {
      this.#reloadTimer = null;
      if (!this.#enabled) return;
      this.#pageTheme = theme;
      this.reload();
    }, 500);
  }

  private readonly onSystemChange = (): void => this.syncSystem();
  private readonly onVisible = (): void => { if (!document.hidden) this.syncSystem(); };
  private readonly onNativeChange = (event: Event): void => {
    if (this.#dispatching) return;
    const theme = (event as CustomEvent<{ theme?: unknown }>).detail?.theme;
    if (theme === (this.#media.matches ? "dark" : "light")) return;
    // Let the site's synchronous menu handler finish, then restore system mode.
    queueMicrotask(() => this.apply(true));
  };

  destroy(): void { this.setEnabled(false); }
}

/** Starts before the body/favorite UI exists and synchronizes all open tabs. */
export async function startThemeSync(settings = new SettingsRepository()): Promise<() => void> {
  const theme = new ThemeController();
  let revision = 0;
  const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "local" || !changes[THEME_KEY]) return;
    revision++;
    const value = changes[THEME_KEY].newValue;
    theme.setEnabled(typeof value === "boolean" ? value : true);
  };
  chrome.storage.onChanged.addListener(onChanged);
  const initialRevision = revision;
  try {
    const value = await settings.load();
    if (revision === initialRevision) theme.setEnabled(value.themeFollowSystem);
  } catch (error) {
    // Do not guess when storage is unavailable; favorites can still initialize.
    console.warn("[B站快捷收藏] 无法读取主题设置", error);
  }
  return () => {
    chrome.storage.onChanged.removeListener(onChanged);
    theme.destroy();
  };
}
