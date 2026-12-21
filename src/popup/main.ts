import { AUTO_NEXT_KEY, PLAYBACK_KEY, SettingsRepository, THEME_KEY } from "../shared/settings";
import { EXTENSION_VERSION } from "../shared/types";
import type { ExtensionStatus, PopupRequest, PopupResponse } from "../shared/types";

const folder = document.querySelector<HTMLElement>("#folder")!;
const version = document.querySelector<HTMLElement>("#version")!;
const connection = document.querySelector<HTMLElement>("#connection")!;
version.textContent = `v${EXTENSION_VERSION}`;
const message = document.querySelector<HTMLElement>("#message")!;
const chooseButton = document.querySelector<HTMLButtonElement>("#choose-folder")!;
const playbackToggle = document.querySelector<HTMLInputElement>("#playback-enabled")!;
const themeToggle = document.querySelector<HTMLInputElement>("#theme-follow-system")!;
const autoNextToggle = document.querySelector<HTMLInputElement>("#block-auto-next")!;
const systemTheme = document.querySelector<HTMLElement>("#system-theme")!;
const localSettings = new SettingsRepository();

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
    return (await chrome.tabs.sendMessage(await activeTabId(), request)) as PopupResponse;
  } catch {
    throw new Error("打开 B站页面后可更换收藏夹");
  }
}

function render(status: ExtensionStatus): void {
  version.textContent = `v${status.version}`;
  connection.textContent =
    status.accountStatus === "error"
      ? "账号读取失败"
      : status.signedIn
        ? "已连接 B站"
        : "尚未登录 B站";
  connection.dataset.state = status.signedIn ? "ready" : "idle";
  folder.textContent = status.folder?.title ?? "默认收藏夹";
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

let tabConnected = false;
void refresh()
  .then(() => {
    tabConnected = true;
  })
  .catch(() => {
    chooseButton.disabled = true;
    connection.textContent = "未在 B站页面";
    connection.dataset.state = "idle";
    if (folder.textContent === "读取中…") folder.textContent = "默认收藏夹（打开 B站可更换）";
  });

const systemMedia = matchMedia("(prefers-color-scheme: dark)");
const renderSystemTheme = () => {
  systemTheme.textContent = `当前系统：${systemMedia.matches ? "深色" : "浅色"}`;
};
renderSystemTheme();
systemMedia.addEventListener("change", renderSystemTheme);

interface ToggleBinding {
  input: HTMLInputElement;
  storageKey: string;
  readValue: (settings: Awaited<ReturnType<SettingsRepository["load"]>>) => boolean;
  saveValue: (enabled: boolean) => Promise<void>;
  saveError: string;
  revision: number;
}

const toggleBindings: ToggleBinding[] = [
  {
    input: playbackToggle,
    storageKey: PLAYBACK_KEY,
    readValue: (s) => s.playbackEnabled,
    saveValue: (enabled) => localSettings.setPlaybackEnabled(enabled),
    saveError: "倍速设置保存失败，请重试",
    revision: 0,
  },
  {
    input: autoNextToggle,
    storageKey: AUTO_NEXT_KEY,
    readValue: (s) => s.blockAutoNext,
    saveValue: (enabled) => localSettings.setBlockAutoNext(enabled),
    saveError: "连播设置保存失败，请重试",
    revision: 0,
  },
  {
    input: themeToggle,
    storageKey: THEME_KEY,
    readValue: (s) => s.themeFollowSystem,
    saveValue: (enabled) => localSettings.setThemeFollowSystem(enabled),
    saveError: "主题设置保存失败，请重试",
    revision: 0,
  },
];

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  for (const binding of toggleBindings) {
    const change = changes[binding.storageKey];
    if (!change) continue;
    binding.revision++;
    binding.input.checked = typeof change.newValue === "boolean" ? change.newValue : true;
  }
});

const initialRevisions = toggleBindings.map((b) => b.revision);
void localSettings
  .load()
  .then((value) => {
    toggleBindings.forEach((binding, index) => {
      if (binding.revision === initialRevisions[index]) binding.input.checked = binding.readValue(value);
      binding.input.disabled = false;
    });
    if (!tabConnected) {
      const savedFolder = Object.values(value.foldersByMid)[0];
      if (savedFolder?.title && (folder.textContent === "读取中…" || folder.textContent?.startsWith("默认收藏夹"))) {
        folder.textContent = savedFolder.title;
      }
    }
  })
  .catch(() => {
    showMessage("无法读取扩展设置，请重新打开扩展");
  });

for (const binding of toggleBindings) {
  binding.input.addEventListener("change", async () => {
    const previous = !binding.input.checked;
    const revision = binding.revision;
    binding.input.disabled = true;
    try {
      await binding.saveValue(binding.input.checked);
      if (message.textContent === binding.saveError) showMessage("");
    } catch {
      if (binding.revision === revision) binding.input.checked = previous;
      showMessage(binding.saveError);
    } finally {
      binding.input.disabled = false;
    }
  });
}
