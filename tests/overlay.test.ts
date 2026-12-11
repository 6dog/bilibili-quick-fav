import { beforeEach, describe, expect, it, vi } from "vitest";
import { OverlayUi } from "../src/content/overlay";
import type { FavoriteSnapshot } from "../src/shared/types";

function snapshot(status: FavoriteSnapshot["status"]): FavoriteSnapshot {
  return {
    status,
    confirmedActive: null, desiredActive: null, revision: 0,
    active: false,
    configured: true,
    folderTitle: "快捷",
  };
}

describe("favorite button responsiveness", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("keeps overlay controls in the viewport layer", () => {
    const ui = new OverlayUi();
    const css = ui.root.querySelector("style")?.textContent ?? "";
    expect(ui.host.style.position).toBe("fixed");
    expect(css).toContain(".cover-button, .detail-button { position: fixed;");
    ui.destroy();
  });

  it("accepts clicks without switching the pointer to a waiting cursor", () => {
    let actions = 0;
    const ui = new OverlayUi();
    ui.showCover({ left: 10, top: 10, right: 210, bottom: 130, width: 200, height: 120 }, snapshot("loading"), () => { actions += 1; });
    expect(ui.coverButton.disabled).toBe(false);
    expect(ui.coverButton.getAttribute("aria-busy")).toBe("true");

    ui.coverButton.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    expect(actions).toBe(1);
    expect(ui.coverButton.classList.contains("pressed")).toBe(true);

    ui.updateCover(snapshot("mutating"));
    expect(ui.coverButton.classList.contains("loading")).toBe(false);
    expect(ui.coverButton.title).not.toMatch(/等待|正在/);
    expect(ui.coverButton.disabled).toBe(false);
    expect(ui.root.querySelector("style")?.textContent).not.toContain("cursor: progress");
    ui.destroy();
  });

  it("closes and settles the picker when cancelled", async () => {
    const ui = new OverlayUi();
    ui.detailButton.focus();
    const selection = ui.chooseFolder([{ id: "20", title: "快捷", favorite: false, mediaCount: 0 }]);
    await vi.waitFor(() => expect(ui.root.activeElement?.classList.contains("folder")).toBe(true));
    const folderButton = ui.root.querySelector<HTMLButtonElement>(".folder")!;
    folderButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, composed: true, shiftKey: false }));
    expect(ui.root.activeElement?.classList.contains("dialog-close")).toBe(true);
    ui.cancelFolderPicker();
    expect(await selection).toBeNull();
    expect(ui.root.querySelector(".backdrop")).toBeNull();
    expect(ui.root.activeElement).toBe(ui.detailButton);
    ui.destroy();
  });
});

it("labels unknown and pending states as reading, never as not collected", () => {
  const ui = new OverlayUi();
  try {
    ui.setDetail(snapshot("unknown"), () => undefined);
    expect(ui.detailButton.title).toBe("正在读取收藏状态…");
    expect(ui.detailButton.getAttribute("aria-busy")).toBe("true");
    ui.setDetail(snapshot("loading"), () => undefined);
    expect(ui.detailButton.title).toBe("正在读取收藏状态…");
    ui.setDetail({ ...snapshot("active"), active: true }, () => undefined);
    expect(ui.detailButton.classList.contains("active")).toBe(true);
    expect(ui.detailButton.querySelector("svg")?.getAttribute("fill")).toBe("#00aeec");
    expect(ui.detailButton.getAttribute("aria-busy")).toBe("false");
  } finally { ui.destroy(); }
});

it("keeps pending feedback visible and does not erase the eventual result", async () => {
  vi.useFakeTimers();
  const ui = new OverlayUi();
  try {
    const clear = ui.showPending("正在取消收藏，等待B站确认…");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ui.root.querySelector(".notice")?.textContent).toContain("正在取消");
    ui.showNotice("已从「快捷」移除");
    clear();
    expect(ui.root.querySelector(".notice")?.textContent).toBe("已从「快捷」移除");
  } finally { ui.destroy(); vi.useRealTimers(); }
});
