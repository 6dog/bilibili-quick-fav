import type { BiliFolder, FavoriteSnapshot, RectLike } from "../shared/types";

const HOST_ID = "qfav-extension-root";

const RIBBON_PATH =
  "M7.2 3.25h9.6A2.45 2.45 0 0 1 19.25 5.7v13.85c0 1.05-1.18 1.66-2.04 1.05l-4.44-3.15a1.35 1.35 0 0 0-1.54 0L6.79 20.6c-.86.61-2.04 0-2.04-1.05V5.7A2.45 2.45 0 0 1 7.2 3.25Z";
const STAR_PATH =
  "M12 7.15c.26 0 .5.15.61.39l.96 2.05 2.25.28c.55.07.77.75.36 1.13l-1.66 1.55.43 2.23c.1.54-.47.96-.96.7L12 14.38l-1.99 1.1c-.49.26-1.06-.16-.96-.7l.43-2.23-1.66-1.55c-.41-.38-.19-1.06.36-1.13l2.25-.28.96-2.05c.11-.24.35-.39.61-.39Z";

function bookmarkSvg(active: boolean, size: number, variant: "cover" | "detail"): string {
  if (variant === "cover") {
    if (active) {
      return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="#ffffff"><path d="${RIBBON_PATH}"/><path d="${STAR_PATH}" fill="#FFB800"/></svg>`;
    }
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${RIBBON_PATH}"/></svg>`;
  }
  if (active) {
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="#00aeec"><path d="${RIBBON_PATH}"/><path d="${STAR_PATH}" fill="#FFE066"/></svg>`;
  }
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${RIBBON_PATH}"/></svg>`;
}

export class OverlayUi {
  readonly host: HTMLDivElement;
  readonly root: ShadowRoot;
  readonly layer: HTMLDivElement;
  readonly coverButton: HTMLButtonElement;
  readonly detailButton: HTMLButtonElement;
  #coverAction: (() => void) | null = null;
  #detailAction: (() => void) | null = null;
  #pickerPromise: Promise<BiliFolder | null> | null = null;
  #cancelPicker: (() => void) | null = null;

  constructor() {
    document.getElementById(HOST_ID)?.remove();
    this.host = document.createElement("div");
    this.host.id = HOST_ID;
    Object.assign(this.host.style, {
      all: "initial",
      position: "fixed",
      inset: "0",
      width: "0",
      height: "0",
      zIndex: "2147483000",
      pointerEvents: "none",
    });
    document.body.appendChild(this.host);
    this.root = this.host.attachShadow({ mode: "open" });
    this.root.appendChild(this.createStyle());
    this.layer = document.createElement("div");
    this.layer.className = "layer";
    this.coverButton = this.createButton("cover-button", 18, "cover");
    this.detailButton = this.createButton("detail-button", 25, "detail");
    this.bindButton(this.coverButton, () => this.#coverAction);
    this.bindButton(this.detailButton, () => this.#detailAction);
    this.layer.append(this.coverButton, this.detailButton);
    this.root.appendChild(this.layer);
  }

  private createStyle(): HTMLStyleElement {
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; color-scheme: light dark; }
      * { box-sizing: border-box; }
      .layer { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; contain: layout style; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; }
      .layer.fullscreen-hidden .cover-button, .layer.fullscreen-hidden .detail-button { display: none !important; }
      button { font: inherit; }
      .cover-button, .detail-button { position: fixed; top: 0; left: 0; display: flex; align-items: center; justify-content: center; margin: 0; padding: 0; border: 0; cursor: pointer; -webkit-tap-highlight-color: transparent; }
      .cover-button {
        width: 28px;
        height: 28px;
        border-radius: 6px;
        color: #ffffff;
        background: rgba(24, 25, 28, 0.78);
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.22);
        opacity: 0;
        visibility: hidden;
        pointer-events: none;
        transition: opacity .1s ease, transform .14s cubic-bezier(.2, .8, .2, 1), background-color .14s ease, box-shadow .14s ease;
      }
      .cover-button.visible { opacity: 1; visibility: visible; pointer-events: auto; }
      .cover-button:hover {
        transform: scale(1.07);
        background: rgba(24, 25, 28, 0.92);
        box-shadow: 0 3px 10px rgba(0, 0, 0, 0.32);
      }
      .cover-button.active {
        color: #ffffff;
        background: linear-gradient(135deg, #1AC4FF 0%, #00AEEC 58%, #008BD6 100%);
        box-shadow: 0 2px 8px rgba(0, 174, 236, 0.42);
      }
      .cover-button.active:hover {
        background: linear-gradient(135deg, #35CEFF 0%, #08B7F6 58%, #0095E4 100%);
        box-shadow: 0 4px 12px rgba(0, 174, 236, 0.54);
      }
      .cover-button.pressed { animation: cover-acknowledge .18s ease-out; }
      .cover-button.loading svg, .detail-button.loading svg { animation: pulse .75s ease-in-out infinite alternate; }
      .detail-button { width: 40px; height: 40px; min-width: 40px; min-height: 40px; color: #61666d; background: transparent; border-radius: 50%; visibility: hidden; pointer-events: none; transition: color .12s ease, background-color .12s ease, transform .12s ease; }
      .detail-button.visible { visibility: visible; pointer-events: auto; }
      .detail-button:hover { color: #00aeec; background: rgba(0, 174, 236, 0.1); }
      .detail-button:focus-visible, .cover-button:focus-visible { outline: 2px solid rgba(0, 174, 236, 0.65); outline-offset: 2px; }
      .detail-button.dark { color: #e3e5e7; }
      .detail-button.dark:hover { color: #3fd0ff; background: rgba(0, 174, 236, 0.18); }
      .detail-button.active { color: #00aeec; }
      .detail-button.pressed { animation: detail-acknowledge .18s ease-out; }
      .notice {
        position: fixed;
        left: 50%;
        top: 72px;
        transform: translateX(-50%);
        max-width: min(420px, calc(100vw - 32px));
        padding: 9px 16px;
        border-radius: 999px;
        color: #fff;
        background: rgba(22, 24, 29, 0.9);
        border: 1px solid rgba(255, 255, 255, 0.14);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.24);
        font-size: 13.5px;
        font-weight: 500;
        line-height: 20px;
        letter-spacing: 0.1px;
        pointer-events: none;
      }
      .backdrop { position: fixed; inset: 0; display: grid; place-items: center; width: 100vw; height: 100vh; padding: 20px; background: rgba(0, 0, 0, 0.48); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); pointer-events: auto; }
      .dialog { width: min(400px, 100%); max-height: 72vh; overflow: auto; padding: 22px; border-radius: 16px; color: #18191c; background: #ffffff; border: 1px solid rgba(0, 0, 0, 0.06); box-shadow: 0 20px 56px rgba(0, 0, 0, 0.28); }
      .dialog h2 { margin: 0 0 6px; font-size: 18px; font-weight: 600; }
      .dialog p { margin: 0 0 16px; color: #61666d; font-size: 13px; line-height: 1.5; }
      .folder { display: flex; align-items: center; justify-content: space-between; width: 100%; margin: 0 0 8px; padding: 11px 14px; border: 1px solid transparent; border-radius: 10px; color: #18191c; background: #f4f5f7; text-align: left; font-size: 14px; cursor: pointer; transition: background-color .12s ease, color .12s ease, transform .1s ease; }
      .folder:hover, .folder:focus-visible { color: #fff; background: #00aeec; outline: none; }
      .dialog-close { float: right; width: 30px; height: 30px; margin: -4px -4px 0 0; border: 0; border-radius: 8px; color: #61666d; background: transparent; font-size: 20px; line-height: 1; cursor: pointer; }
      .dialog-close:hover { background: rgba(0, 0, 0, 0.06); color: #18191c; }
      @media (prefers-color-scheme: dark) {
        .dialog { color: #e8eaed; background: #24262b; border-color: rgba(255, 255, 255, 0.1); box-shadow: 0 20px 56px rgba(0, 0, 0, 0.55); }
        .dialog p { color: #9ea4ad; }
        .folder { color: #e8eaed; background: #2f3239; }
        .folder:hover, .folder:focus-visible { color: #fff; background: #009cd6; }
        .dialog-close { color: #9ea4ad; }
        .dialog-close:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
      }
      @keyframes pulse { from { opacity: .4; } to { opacity: 1; } }
      @keyframes cover-acknowledge { 50% { transform: scale(0.9); filter: brightness(1.18); } }
      @keyframes detail-acknowledge { 50% { transform: scale(0.88); } }
    `;
    return style;
  }

  private createButton(className: string, size: number, variant: "cover" | "detail"): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.iconSize = String(size);
    button.dataset.variant = variant;
    button.innerHTML = bookmarkSvg(false, size, variant);
    return button;
  }

  private stopEvent(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  private bindButton(button: HTMLButtonElement, action: () => (() => void) | null): void {
    const acknowledge = () => {
      button.classList.remove("pressed");
      void button.offsetWidth;
      button.classList.add("pressed");
      window.setTimeout(() => button.classList.remove("pressed"), 180);
    };
    button.addEventListener("click", (event) => {
      this.stopEvent(event);
      acknowledge();
      action()?.();
    });
    for (const name of ["pointerdown", "mousedown", "mouseup", "pointerup"]) {
      button.addEventListener(name, (event) => this.stopEvent(event), true);
    }
  }

  private renderButton(button: HTMLButtonElement, snapshot: FavoriteSnapshot): void {
    const size = Number(button.dataset.iconSize) || 19;
    const variant = button.dataset.variant === "detail" ? "detail" : "cover";
    const activeKey = String(snapshot.active);
    if (button.dataset.active !== activeKey) {
      button.innerHTML = bookmarkSvg(snapshot.active, size, variant);
      button.dataset.active = activeKey;
    }
    button.classList.toggle("active", snapshot.active);
    button.classList.toggle("loading", snapshot.status === "unknown" || snapshot.status === "loading");
    button.disabled = false;
    button.setAttribute("aria-busy", String(snapshot.status === "unknown" || snapshot.status === "loading"));
    button.title = snapshot.status === "error"
      ? `${snapshot.message || "读取失败"}，点击重试`
      : snapshot.status === "unknown" || snapshot.status === "loading"
      ? "正在读取收藏状态…"
      : snapshot.configured
        ? snapshot.active
          ? `从「${snapshot.folderTitle || "收藏夹"}」取消收藏`
          : `收藏到「${snapshot.folderTitle || "收藏夹"}」`
        : "点击收藏到默认收藏夹";
    button.setAttribute("aria-label", button.title);
  }

  showCover(rect: RectLike, snapshot: FavoriteSnapshot, action: () => void): void {
    this.#coverAction = action;
    this.coverButton.style.left = `${Math.round(rect.left + 8)}px`;
    this.coverButton.style.top = `${Math.round(rect.top + 8)}px`;
    this.renderButton(this.coverButton, snapshot);
    this.coverButton.classList.add("visible");
  }

  updateCover(snapshot: FavoriteSnapshot): void {
    this.renderButton(this.coverButton, snapshot);
  }

  hideCover(): void {
    this.#coverAction = null;
    this.coverButton.classList.remove("visible");
  }

  setDetail(snapshot: FavoriteSnapshot, action: () => void): void {
    this.#detailAction = action;
    this.renderButton(this.detailButton, snapshot);
  }

  positionDetail(x: number, y: number, dark: boolean, visible: boolean): void {
    this.detailButton.style.left = `${Math.round(x)}px`;
    this.detailButton.style.top = `${Math.round(y)}px`;
    this.detailButton.classList.toggle("dark", dark);
    this.detailButton.classList.toggle("visible", visible);
  }

  hideDetail(): void {
    this.#detailAction = null;
    this.detailButton.classList.remove("visible");
  }

  setFullscreenHidden(hidden: boolean): void {
    this.layer.classList.toggle("fullscreen-hidden", hidden);
    if (hidden) this.hideCover();
  }

  showPending(message: string): () => void {
    this.showNotice(message, 0);
    const notice = this.root.querySelector(".notice");
    return () => notice?.remove();
  }

  showNotice(message: string, duration = 3200): void {
    this.root.querySelector(".notice")?.remove();
    const notice = document.createElement("div");
    notice.className = "notice";
    notice.setAttribute("role", "status");
    notice.textContent = message;
    this.layer.appendChild(notice);
    if (duration > 0) window.setTimeout(() => notice.remove(), duration);
  }

  chooseFolder(folders: BiliFolder[]): Promise<BiliFolder | null> {
    if (this.#pickerPromise) return this.#pickerPromise;
    this.#pickerPromise = new Promise((resolve) => {
      const backdrop = document.createElement("div");
      backdrop.className = "backdrop";
      const dialog = document.createElement("section");
      dialog.className = "dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-label", "选择快捷收藏夹");
      const title = document.createElement("h2");
      title.textContent = "选择目标收藏夹";
      const hint = document.createElement("p");
      hint.textContent = "在首页、UP主空间、搜索或视频页点击书签时，将收藏到该目录。";
      const closeButton = document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "dialog-close";
      closeButton.textContent = "×";
      closeButton.setAttribute("aria-label", "关闭选择框");
      dialog.append(closeButton, title, hint);
      const focused = this.root.activeElement ?? document.activeElement;
      const previousFocus = focused instanceof HTMLElement ? focused : null;

      let settled = false;
      const close = (folder: BiliFolder | null) => {
        if (settled) return;
        settled = true;
        document.removeEventListener("keydown", onKeyDown, true);
        backdrop.remove();
        this.#pickerPromise = null;
        this.#cancelPicker = null;
        previousFocus?.focus();
        resolve(folder);
      };
      this.#cancelPicker = () => close(null);
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") close(null);
        if (event.key === "Tab") {
          const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
          const first = buttons[0];
          const last = buttons.at(-1);
          if (!buttons.includes(this.root.activeElement as HTMLButtonElement)) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          } else if (event.shiftKey && this.root.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && this.root.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      };
      document.addEventListener("keydown", onKeyDown, true);
      closeButton.addEventListener("click", () => close(null));

      for (const [index, folder] of folders.entries()) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "folder";
        button.textContent = `${folder.title}（${folder.mediaCount} 个视频）`;
        button.addEventListener("click", () => close(folder));
        dialog.appendChild(button);
        if (index === 0) window.setTimeout(() => { if (!settled) button.focus(); }, 0);
      }
      backdrop.addEventListener("click", (event) => {
        if (event.target === backdrop) close(null);
      });
      backdrop.appendChild(dialog);
      this.layer.appendChild(backdrop);
    });
    return this.#pickerPromise;
  }

  cancelFolderPicker(): void {
    this.#cancelPicker?.();
  }

  destroy(): void {
    this.cancelFolderPicker();
    this.host.remove();
  }
}
