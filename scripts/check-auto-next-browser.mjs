#!/usr/bin/env node
import assert from 'node:assert/strict';
import { Cdp, wait } from './browser-cdp.mjs';

const id = process.env.QFAV_EXTENSION_ID;
assert(id, 'QFAV_EXTENSION_ID is required');
const cdp = await Cdp.connect();
const pages = [];
let popup;
let initial;
const key = 'qfav.block-auto-next.v1';
const url = process.env.QFAV_TEST_URL || 'https://www.bilibili.com/video/BV1GJ411x7h7/';
async function until(page, expression, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await cdp.eval(page, expression)) return;
    await wait(250);
  }
  const state = await cdp.eval(page, `({url:location.href,video:[...document.querySelectorAll("video")].map(v=>({time:v.currentTime,duration:v.duration,paused:v.paused,ended:v.ended,seeking:v.seeking,readyState:v.readyState,error:v.error?.code}))})`);
  throw new Error(`Timed out: ${expression}; ${JSON.stringify(state)}`);
}
async function setEnabled(enabled) {
  await cdp.eval(popup, `chrome.storage.local.set({[${JSON.stringify(key)}]:${enabled}})`);
  await wait(500);
}
try {
  popup = await cdp.page(`chrome-extension://${id}/popup/index.html`);
  pages.push(popup);
  await until(popup, "document.querySelector('#block-auto-next') && !document.querySelector('#block-auto-next').disabled");
  initial = await cdp.eval(popup, `chrome.storage.local.get(${JSON.stringify(key)})`);
  console.log("auto-next: popup ready");
  await setEnabled(true);
  const page = await cdp.page(url);
  pages.push(page);
  await until(page, "document.querySelector('#qfav-extension-root') && document.querySelector('.bpx-player-video-wrap video')?.duration > 1");
  // Let the native player finish restoring its saved playback position first.
  await wait(5000);
  console.log("auto-next: real video ready");
  const original = await cdp.eval(page, 'location.pathname');
  // These are actual media seeks and browser-generated ended events, not dispatchEvent.
  await cdp.eval(page, `(() => {
    const v = document.querySelector('.bpx-player-video-wrap video');
    window.__qfavEnded = 0;
    window.__qfavReachedEnd = false;
    window.addEventListener('ended', () => window.__qfavEnded++, true);
    v.addEventListener('timeupdate', () => { if (v.currentTime >= v.duration - .15) window.__qfavReachedEnd = true; });
    v.currentTime = v.duration - .5;
    void v.play().catch(() => {});return true;
  })()`, true);
  await until(page, "document.querySelector('.bpx-player-video-wrap video')?.ended", 60000);
  console.log("auto-next: real ended reached");
  await wait(8000);
  const stopped = await cdp.eval(page, `({path:location.pathname,ended:document.querySelector('.bpx-player-video-wrap video')?.ended, nativeEvents:window.__qfavEnded,reachedEnd:window.__qfavReachedEnd})`);
  assert.equal(stopped.path, original);
  assert.equal(stopped.ended, true);
  assert.equal(stopped.reachedEnd, true);
  assert.equal(stopped.nativeEvents, 0, 'Native ended propagation was not blocked');

  // Setting changes must affect the already-open page; replay must still work.
  console.log("auto-next: blocked end verified");
  await setEnabled(false);
  await cdp.eval(page, `(() => {const v=document.querySelector('.bpx-player-video-wrap video');v.currentTime=v.duration-.5;void v.play().catch(() => {});return true;})()`, true);
  await until(page, 'window.__qfavEnded > 0', 60000);
  console.log('auto-next: disabled end verified');
  await setEnabled(true);
  await cdp.eval(page, `(() => {const v=document.querySelector('.bpx-player-video-wrap video');v.currentTime=0;void v.play().catch(() => {});return true;})()`, true);
  await until(page, "document.querySelector('.bpx-player-video-wrap video')?.currentTime > .1");
  assert(await cdp.eval(page, "!document.querySelector('.bpx-player-video-wrap video').paused"));

  // Use a real mouse click on the page's first recommended video, in this tab.
  const next = await cdp.eval(page, `(() => {
    const a = document.querySelector('.recommend-list a[href*="/video/BV"],.video-page-card-small a[href*="/video/BV"]');
    if (!a) return null;
    a.target='_self';a.scrollIntoView({block:'center'});
    const r=a.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,href:a.href};
  })()`);
  assert(next, 'Recommended video link not found');
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount:1,x:next.x,y:next.y}, page.sessionId);
  await until(page, `location.pathname !== ${JSON.stringify(original)}`);
  console.log(JSON.stringify({ok:true,realMediaEnd:true,stayedOnVideo:true,liveToggle:true,replay:true,manualRecommendationClick:true}));
} finally {
  if (popup && initial) {
    if (Object.hasOwn(initial, key)) await cdp.eval(popup, `chrome.storage.local.set(${JSON.stringify(initial)})`);
    else await cdp.eval(popup, `chrome.storage.local.remove(${JSON.stringify(key)})`);
  }
  for (const page of pages.reverse()) await cdp.send('Target.closeTarget', {targetId:page.targetId}).catch(()=>{});
  cdp.close();
}
