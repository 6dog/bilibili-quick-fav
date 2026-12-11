#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Cdp, wait } from "./browser-cdp.mjs";

const version = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
const id = process.env.QFAV_EXTENSION_ID;
assert(id, "QFAV_EXTENSION_ID must identify the loaded extension");
const key = "qfav.theme-follow-system.v1";
const cdp = await Cdp.connect();
const pages = [];
const results = [];
const control = await cdp.page(`chrome-extension://${id}/popup/index.html`);
await wait(500);
const original = await cdp.eval(control, `chrome.storage.local.get(${JSON.stringify(key)})`);
const setEnabled = enabled => cdp.eval(control, `chrome.storage.local.set({[${JSON.stringify(key)}]: ${JSON.stringify(enabled)}})`);
const emulate = (page, theme) => cdp.send("Emulation.setEmulatedMedia", {
  features: [{ name: "prefers-color-scheme", value: theme }],
}, page.sessionId);
async function until(page, expression, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await cdp.eval(page, expression);
    if (value) return value;
    await wait(150);
  }
  throw new Error(`Timed out: ${expression}`);
}
async function state(page) {
  return cdp.eval(page, `({
    dark: document.documentElement.classList.contains('bili_dark'),
    css: document.getElementById('__css-map__')?.href ?? null,
    background: getComputedStyle(document.body).backgroundColor,
    surface: getComputedStyle(document.documentElement).getPropertyValue('--bg1').trim(),
    darkReader: document.documentElement.hasAttribute('data-darkreader-mode'),
    rate: document.querySelector('.bpx-player-video-wrap video')?.playbackRate ?? null,
    video: !!document.querySelector('.bpx-player-video-wrap video'),
    version: document.getElementById('qfav-extension-root')?.dataset.version,
  })`);
}
async function assertTheme(page, theme) {
  await until(page, `document.documentElement.classList.contains('bili_dark') === ${theme === "dark"}`);
  await wait(600);
  const s = await state(page);
  assert.equal(s.dark, theme === "dark");
  assert.equal(s.version, version);
  assert.equal(s.darkReader, false, "Dark Reader must be excluded for native-theme acceptance");
  if (s.css) assert.match(s.css, new RegExp(`/${theme}(_all)?\\.css(?:[?#]|$)`));
  return s;
}
async function screenshot(page, name) {
  if (!process.env.QFAV_THEME_SCREENSHOT_DIR) return;
  await mkdir(process.env.QFAV_THEME_SCREENSHOT_DIR, { recursive: true });
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" }, page.sessionId);
  await writeFile(path.join(process.env.QFAV_THEME_SCREENSHOT_DIR, name), Buffer.from(data, "base64"));
}

try {
  await setEnabled(true);
  for (const [label, url] of [
    ["home", "https://www.bilibili.com/"],
    ["dynamic", "https://t.bilibili.com/"],
    ["search", "https://search.bilibili.com/all?keyword=Chrome"],
    ["space", "https://space.bilibili.com/2"],
    ["video", "https://www.bilibili.com/video/BV1AxtJ6NEFR/"],
  ]) {
    const page = await cdp.page("about:blank");
    pages.push(page);
    // Exercise first load under a dark system before the content script starts.
    await emulate(page, "dark");
    await cdp.send("Page.navigate", { url }, page.sessionId);
    await until(page, `document.getElementById('qfav-extension-root')?.dataset.version === ${JSON.stringify(version)}`, 30000);
    await wait(2500);
    if (label === "video") {
      await until(page, "document.querySelector('.bpx-player-video-wrap video')", 30000);
    }
    const dark = await assertTheme(page, "dark");
    if (label === "dynamic") await screenshot(page, "dynamic-dark.png");
    const beforeRefresh = await cdp.eval(page, "performance.timeOrigin");
    await emulate(page, "light");
    await until(page, `performance.timeOrigin !== ${beforeRefresh} && document.getElementById('qfav-extension-root')?.dataset.version === ${JSON.stringify(version)}`, 30000);
    const afterRefresh = await cdp.eval(page, "performance.timeOrigin");
    const light = await assertTheme(page, "light");
    await wait(1000);
    assert.equal(await cdp.eval(page, "performance.timeOrigin"), afterRefresh, "theme refresh loop detected");
    if (label === "dynamic") await screenshot(page, "dynamic-light.png");
    assert.notEqual(dark.surface || dark.background, light.surface || light.background, `${label}: native colors did not change`);
    // The site attempts a manual override while follow-system is enabled.
    await cdp.eval(page, `(() => {
      document.documentElement.classList.add('bili_dark');
      const link = document.getElementById('__css-map__');
      if (link) link.href = link.href.replace('/light', '/dark');
      document.dispatchEvent(new CustomEvent('biliThemeChange', {detail: {theme: 'dark'}}));
    })()`);
    await assertTheme(page, "light");
    if (label === "video") await until(page, "document.querySelector('.bpx-player-video-wrap video')", 30000);
    results.push({ label, dark: "pass", light: "pass", manualOverride: "pass", singleRefresh: "pass", noRefreshLoop: "pass", surfaceDark: dark.surface, surfaceLight: light.surface });
    console.log(JSON.stringify(results.at(-1)));
  }
  // Toggle using the actual popup UI and observe all content scripts.
  const popup = control;
  await until(popup, "document.getElementById('theme-follow-system') && !document.getElementById('theme-follow-system').disabled");
  assert.equal(await cdp.eval(popup, "document.getElementById('theme-follow-system').checked"), true);
  await cdp.eval(popup, "document.getElementById('theme-follow-system').click()");
  await wait(500);
  for (const page of pages) {
    await emulate(page, "dark");
    await wait(150);
    assert.equal((await state(page)).dark, false, "disabled setting was not synchronized");
  }
  await cdp.eval(popup, "document.getElementById('theme-follow-system').click()");
  for (const page of pages) await assertTheme(page, "dark");
  const dynamic = pages[1];
  await cdp.send("Page.reload", {}, dynamic.sessionId);
  await until(dynamic, `document.getElementById('qfav-extension-root')?.dataset.version === ${JSON.stringify(version)}`);
  await assertTheme(dynamic, "dark");
  // A real action popup is foregrounded. Background extension tabs may defer
  // matchMedia change events until Chrome renders them again.
  await cdp.send("Page.bringToFront", {}, popup.sessionId);
  await emulate(popup, "dark");
  await until(popup, "document.getElementById('system-theme').textContent === '当前系统：深色'");
  await screenshot(popup, "theme-settings.png");
  results.push({ label: "settings", popupToggle: "pass", fiveTabSync: "pass", reloadPersistence: "pass", liveSystemLabel: "pass" });
  console.log(JSON.stringify({ ok: true, version, validation: "Chrome media emulation; macOS appearance unchanged", results }, null, 2));
} finally {
  try {
    if (Object.hasOwn(original, key)) await setEnabled(original[key]);
    else await cdp.eval(control, `chrome.storage.local.remove(${JSON.stringify(key)})`);
  } finally {
    for (const page of pages.reverse()) await cdp.send("Target.closeTarget", { targetId: page.targetId }).catch(() => {});
    await cdp.send("Target.closeTarget", { targetId: control.targetId }).catch(() => {});
    cdp.close();
  }
}
