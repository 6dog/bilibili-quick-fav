#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Cdp, wait } from "./browser-cdp.mjs";

const id = process.env.QFAV_EXTENSION_ID;
assert(id, "QFAV_EXTENSION_ID is required");
const cdp = await Cdp.connect();
let host;
let popup;
try {
  host = await cdp.send("Target.createTarget", { url: "about:blank", forTab: true });
  await cdp.send("Target.activateTarget", { targetId: host.targetId });
  // Opening popup/index.html in a normal tab cannot exercise Chrome's popup
  // intrinsic size calculation. Trigger the real browser action instead.
  await cdp.send("Extensions.triggerAction", { id, targetId: host.targetId });
  for (let attempt = 0; attempt < 40; attempt++) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const target = targetInfos.find(item => item.url === `chrome-extension://${id}/popup/index.html`);
    if (target) {
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
      popup = { targetId: target.targetId, sessionId };
      break;
    }
    await wait(100);
  }
  assert(popup, "Chrome did not open its action popup");
  await wait(700);
  for (const scheme of ["light", "dark"]) {
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }, popup.sessionId);
    await wait(250);
    const state = await cdp.eval(popup, `({
      manifestVersion: chrome.runtime.getManifest().version,
      codeVersion: document.getElementById('version')?.textContent,
      viewport: {width: innerWidth, height: innerHeight},
      bodyWidth: document.body.getBoundingClientRect().width,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      headingHeight: document.querySelector('h1').getBoundingClientRect().height,
      background: getComputedStyle(document.body).backgroundColor,
    })`);
    console.log(JSON.stringify({ scheme, ...state }));
    assert(state.viewport.width >= 340 && state.viewport.width <= 380, `Action popup collapsed to ${state.viewport.width}px`);
    assert.equal(state.bodyWidth, 352);
    assert(state.scrollWidth <= state.viewport.width, "Action popup has horizontal overflow");
    assert(state.scrollHeight <= state.viewport.height, "Default action popup is vertically clipped");
    assert(state.headingHeight <= 30, "Heading unexpectedly wraps vertically");
    if (process.env.QFAV_POPUP_SCREENSHOT_DIR) {
      const directory = process.env.QFAV_POPUP_SCREENSHOT_DIR;
      await mkdir(directory, { recursive: true });
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" }, popup.sessionId);
      await writeFile(path.join(directory, `actual-popup-${scheme}.png`), Buffer.from(data, "base64"));
    }
  }
  console.log(JSON.stringify({ ok: true, actualActionPopup: true, lightAndDark: "pass" }));
} finally {
  if (popup) await cdp.send("Target.closeTarget", { targetId: popup.targetId }).catch(() => {});
  if (host) await cdp.send("Target.closeTarget", { targetId: host.targetId }).catch(() => {});
  cdp.close();
}
