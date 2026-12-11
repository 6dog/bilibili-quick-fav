import { ViewerCache } from "../shared/viewer-cache";
import { FavoriteCache, validFavoriteScope, validConfirmedFavorite } from "../shared/favorite-cache";
const viewerCache = new ViewerCache();
const favorites = new FavoriteCache();
const SESSION_KEY = "qfav.confirmed-session.v1";
// storage.session is browser-session memory, including across worker sleeps.
// Serialize confirms so an older asynchronous save cannot replace a newer one.
let ready = chrome.storage.session.get(SESSION_KEY).then(value => favorites.restore(value[SESSION_KEY])).catch(() => {});
const ports = new Set<chrome.runtime.Port>();
const allowedSender = (sender: chrome.runtime.MessageSender) => {
  if (sender.id !== chrome.runtime.id) return false;
  try { return /^(www|search|space|t)\.bilibili\.com$/.test(new URL(sender.url ?? "").hostname); }
  catch { return false; }
};
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "qfav-favorites" || !port.sender || !allowedSender(port.sender)) return;
  ports.add(port); port.onDisconnect.addListener(() => ports.delete(port));
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === "QFAV_DISPLAY_VIEWER") {
    if (message.action === "remember") viewerCache.remember(message.mid);
    else if (message.action !== "read") return;
    respond({ mid: viewerCache.read() }); return;
  }
  if (!allowedSender(sender)) return;
  const read = message?.type === "QFAV_FAVORITE_READ" && validFavoriteScope(message.scope);
  const resume = message?.type === "QFAV_FAVORITE_RESUME";
  const confirm = message?.type === "QFAV_FAVORITE_CONFIRM" && validConfirmedFavorite(message.record);
  if (!read && !resume && !confirm) return;
  ready = ready.then(async () => {
    if (read) { respond({ record: favorites.read(message.scope) }); return; }
    if (resume) { respond({ records: favorites.snapshot() }); return; }
    const record = favorites.remember(message.record);
    for (const port of ports) {
      try { port.postMessage({ record, source: message.source }); } catch { ports.delete(port); }
    }
    try { await chrome.storage.session.set({ [SESSION_KEY]: favorites.snapshot() }); } catch { /* Live relay still works. */ }
    respond({ ok: true });
  }).catch(() => { respond({ error: true }); });
  return true;
});
