import { AUTO_NEXT_KEY, SettingsRepository, THEME_KEY } from "../shared/settings";
import { EXTENSION_VERSION } from "../shared/types";
import type { ExtensionStatus, PopupRequest, PopupResponse } from "../shared/types";

const folder = document.querySelector<HTMLElement>("#folder")!;
const version = document.querySelector<HTMLElement>("#version")!;
const connection = document.querySelector<HTMLElement>("#connection")!;
version.textContent = `v${EXTENSION_VERSION}`;
const message = document.querySelector<HTMLElement>("#message")!;
const chooseButton = document.querySelector<HTMLButtonElement>("#choose-folder")!;
const playbackToggle = document.querySelector<HTMLInputElement>("#playback-enabled")!;

function showMessage(text: string, tone: "error" | "hint" = "error"): void {
  message.dataset.tone = tone;
  message.textContent = text;
}

async function activeTabId(): Promise<number> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("请先打开一个B站页面");
  return tab.id;
}

async function send(request: PopupRequest): Promise<PopupResponse> {
  try {
    return await chrome.tabs.sendMessage(await activeTabId(), request) as PopupResponse;
  } catch {
    throw new Error("请在B站页面中使用这个扩展");
  }
}

function render(status: ExtensionStatus): void {
  version.textContent = `v${status.version}`;
  connection.textContent = status.accountStatus === "error" ? "账号读取失败" : status.signedIn ? "已连接 B站" : "尚未登录 B站";
  connection.dataset.state = status.signedIn ? "ready" : "idle";
  folder.textContent = status.folder?.title ?? "尚未选择";
  playbackToggle.checked = status.playbackEnabled;
  chooseButton.disabled = !status.signedIn;
}

async function refresh(): Promise<void> {
  showMessage("");
  const response = await send({ type: "GET_STATUS" });
  if (!response.ok || !response.status) throw new Error(response.ok ? "无法读取状态" : response.error);
  render(response.status);
}

chooseButton.addEventListener("click", async () => {
  chooseButton.disabled = true;
  try {
    const response = await send({ type: "OPEN_FOLDER_PICKER" });
    if (!response.ok) throw new Error(response.error);
    window.close();
  } catch (error) {
    showMessage(error instanceof Error ? error.message : "操作失败");
    chooseButton.disabled = false;
  }
});

playbackToggle.addEventListener("change", async () => {
  playbackToggle.disabled = true;
  try {
    const response = await send({ type: "SET_PLAYBACK_ENABLED", enabled: playbackToggle.checked });
    if (!response.ok) throw new Error(response.error);
  } catch (error) {
    playbackToggle.checked = !playbackToggle.checked;
    showMessage(error instanceof Error ? error.message : "操作失败");
  } finally {
    playbackToggle.disabled = false;
  }
});

void refresh().catch((error) => {
  folder.textContent = "请先打开 B站页面";
  chooseButton.disabled = true;
  playbackToggle.disabled = true;
  connection.textContent = "未连接 B站";
  connection.dataset.state = "idle";
  showMessage(error instanceof Error ? error.message : "连接失败", "hint");
});

// Theme preferences remain available even when the active tab is not Bilibili.
const themeToggle = document.querySelector<HTMLInputElement>("#theme-follow-system")!;
const systemTheme = document.querySelector<HTMLElement>("#system-theme")!;
const themeSettings = new SettingsRepository();
const systemMedia = matchMedia("(prefers-color-scheme: dark)");
const renderSystemTheme = () => {
  systemTheme.textContent = `当前系统：${systemMedia.matches ? "深色" : "浅色"}`;
};
renderSystemTheme();
systemMedia.addEventListener("change", renderSystemTheme);
let themeRevision = 0;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[THEME_KEY]) return;
  themeRevision++;
  themeToggle.checked = typeof changes[THEME_KEY].newValue === "boolean" ? changes[THEME_KEY].newValue : true;
});
const initialThemeRevision = themeRevision;
void themeSettings.load().then(value => {
  if (themeRevision === initialThemeRevision) themeToggle.checked = value.themeFollowSystem;
  themeToggle.disabled = false;
}).catch(() => { showMessage("无法读取主题设置，请重新打开扩展"); });
themeToggle.addEventListener("change", async () => {
  const previous = !themeToggle.checked;
  const revision = themeRevision;
  themeToggle.disabled = true;
  try {
    await themeSettings.setThemeFollowSystem(themeToggle.checked);
    if (message.textContent === "主题设置保存失败，请重试") showMessage("");
  } catch {
    if (themeRevision === revision) themeToggle.checked = previous;
    showMessage("主题设置保存失败，请重试");
  } finally {
    themeToggle.disabled = false;
  }
});

// Playback preferences are available without a connected Bilibili tab.
const autoNextToggle = document.querySelector<HTMLInputElement>("#block-auto-next")!;
let autoNextRevision = 0;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[AUTO_NEXT_KEY]) return;
  autoNextRevision++;
  autoNextToggle.checked = typeof changes[AUTO_NEXT_KEY].newValue === "boolean" ? changes[AUTO_NEXT_KEY].newValue : true;
});
const initialAutoNextRevision = autoNextRevision;
void themeSettings.load().then(value => {
  if (autoNextRevision === initialAutoNextRevision) autoNextToggle.checked = value.blockAutoNext;
  autoNextToggle.disabled = false;
}).catch(() => { showMessage("无法读取连播设置，请重新打开扩展"); });
autoNextToggle.addEventListener("change", async () => {
  const previous = !autoNextToggle.checked;
  const revision = autoNextRevision;
  autoNextToggle.disabled = true;
  try {
    await themeSettings.setBlockAutoNext(autoNextToggle.checked);
    if (message.textContent === "连播设置保存失败，请重试") showMessage("");
  } catch {
    if (autoNextRevision === revision) autoNextToggle.checked = previous;
    showMessage("连播设置保存失败，请重试");
  } finally {
    autoNextToggle.disabled = false;
  }
});
