#!/usr/bin/env node
// Real mouse input against a real loaded extension, with every Bilibili response
// fulfilled locally. This never sends a favorite mutation to a real account.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {Cdp,wait} from './browser-cdp.mjs';
const version=process.env.QFAV_EXPECTED_VERSION||JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
const id=process.env.QFAV_EXTENSION_ID;assert(id);
const c=await Cdp.connect();const pages=[];const requests=[];const writes=[];const errors=[];
let active=false;let firstRead=true;let rejectNextWrite=false;
let releaseFirstWrite;const firstWriteGate=new Promise(resolve=>{releaseFirstWrite=resolve;});
const html=`<!doctype html><html><body><div id="biliMainHeader"><div class="header-avatar-wrap"><a class="header-entry-avatar" href="https://space.bilibili.com/10">账号</a></div></div><a id="cover" href="https://www.bilibili.com/video/BV1AuyxzuEnK/" style="display:block;width:320px;height:180px;margin-top:30px"><img style="width:320px;height:180px" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='180'%3E%3Crect width='320' height='180' fill='lightblue'/%3E%3C/svg%3E"></a><div id="bilibili-player" style="width:640px;height:300px;margin-top:20px;background:#eee"></div><div class="video-toolbar-left" style="width:320px;height:40px;margin-top:12px">原生操作栏</div></body></html>`;
c.socket.addEventListener('message',async e=>{
 const m=JSON.parse(e.data);if(m.method!=='Fetch.requestPaused')return;
 const {requestId,request}=m.params;const url=new URL(request.url);
 try{
  let status=200;let body=html;let api=url.hostname==='api.bilibili.com';
  if(api){
   requests.push({path:url.pathname,method:request.method,at:Date.now()});
   if(url.pathname==='/x/web-interface/nav')body=JSON.stringify({code:0,data:{mid:10,isLogin:true}});
   else if(url.pathname==='/x/v3/fav/folder/created/list'){
    const saved=active;
    if(firstRead){firstRead=false;await wait(2500);}
    body=JSON.stringify({code:0,data:{count:2,has_more:false,list:[{id:20,title:'快捷',fav_state:Number(saved),media_count:2},{id:30,title:'其他',fav_state:1,media_count:3}]}});
   }else if(url.pathname==='/x/v3/fav/resource/deal'){
    assert.equal(request.method,'POST');
    const p=new URLSearchParams(request.postData);assert.equal(p.get('rid'),'117649254259593');
    const adding=p.get('add_media_ids');const removing=p.get('del_media_ids');
    assert((adding==='20'&&!removing)||(removing==='20'&&!adding),'Only selected folder may change');
    const desired=adding==='20';
    writes.push({folderId:'20',active:desired,accepted:!rejectNextWrite});
    if(writes.length===1)await firstWriteGate;
    await wait(350);
    if(rejectNextWrite){status=412;body='blocked';}else{active=desired;body=JSON.stringify({code:0,data:null});}
   }else throw new Error('Unexpected API path '+url.pathname);
  }
  const origin=request.headers.Origin||request.headers.origin||'https://www.bilibili.com';
  await c.send('Fetch.fulfillRequest',{requestId,responseCode:status,body:Buffer.from(body).toString('base64'),responseHeaders:[{name:'Content-Type',value:api?'application/json':'text/html'},{name:'Access-Control-Allow-Origin',value:origin},{name:'Access-Control-Allow-Credentials',value:'true'},...(!api?[{name:'Set-Cookie',value:'bili_jct=qfav_mock_only; Path=/; Secure; SameSite=Lax'}]:[])]},m.sessionId);
 }catch(error){errors.push(String(error));await c.send('Fetch.failRequest',{requestId,errorReason:'Aborted'},m.sessionId).catch(()=>{});}
});
async function until(p,expr,timeout=20000){const deadline=Date.now()+timeout;while(Date.now()<deadline){const value=await c.eval(p,expr);if(value)return value;await wait(50);}throw new Error('Timed out: '+expr);}
const root=`document.querySelector('#qfav-extension-root')?.shadowRoot`;
const button=`${root}?.querySelector('.cover-button')`;
async function untilWriteCount(count){
 const deadline=Date.now()+20000;while(writes.length<count&&Date.now()<deadline)await wait(50);
 assert.equal(writes.length,count,JSON.stringify({writes,requests}));await wait(500);
}
async function click(p,selector=button){
 const r=await c.eval(p,`(()=>{const r=${selector}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
 await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:r.x,y:r.y},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,x:r.x,y:r.y},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,x:r.x,y:r.y},p.sessionId);
}
try{
 const ctrl=await c.page(`chrome-extension://${id}/popup/index.html`);pages.push(ctrl);
 await until(ctrl,`typeof chrome!=='undefined'&&!!chrome.storage?.local`);
 await c.eval(ctrl,`chrome.storage.local.set({'qfav.folder.v2.10':{id:'20',title:'快捷'},'qfav.theme-follow-system.v1':false,'qfav.playback.v2':false,'qfav.request-budget.v1':{nextAt:Date.now()+1800000,blockedUntil:Date.now()+1800000}})`);
 const p=await c.page('about:blank');pages.push(p);
 await c.send('Fetch.enable',{patterns:[{urlPattern:'https://*.bilibili.com/*',requestStage:'Request'}]},p.sessionId);
 await c.send('Page.navigate',{url:'https://www.bilibili.com/qfav-cover-click-test'},p.sessionId);
 await until(p,`document.querySelector('#qfav-extension-root')?.dataset.version===${JSON.stringify(version)}`);
 await c.send('Page.bringToFront',{},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:70,y:100},p.sessionId);
 await until(p,`${button}?.title==='正在读取收藏状态…' && ${button}?.classList.contains('visible')`);
 const readDeadline=Date.now()+10000;
 while(!requests.some(r=>r.path==='/x/v3/fav/folder/created/list')&&Date.now()<readDeadline)await wait(20);
 assert(requests.some(r=>r.path==='/x/v3/fav/folder/created/list'),'Initial read must be in flight');
 const detailButton=`${root}?.querySelector('.detail-button')`;
 const detail=await c.page('about:blank');pages.push(detail);
 await c.send('Fetch.enable',{patterns:[{urlPattern:'https://*.bilibili.com/*',requestStage:'Request'}]},detail.sessionId);
 await c.send('Page.navigate',{url:'https://www.bilibili.com/video/BV1AuyxzuEnK/'},detail.sessionId);
 await until(detail,`${detailButton}?.classList.contains('visible') && ${detailButton}?.getAttribute('aria-busy')==='false'`);
 await c.send('Page.bringToFront',{},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:70,y:100},p.sessionId);
 // Click while the original read is still pending. Old code swallowed this.
 const clickStart=Date.now();await click(p);
 const immediate=await c.eval(p,`({blue:${button}.classList.contains('active'),busy:${button}.getAttribute('aria-busy'),notice:${root}.querySelector('.notice')?.textContent})`);
 console.log(JSON.stringify({stage:'first-click',immediate,requests}));
 assert.equal(immediate.blue,true,'A click during loading must retain the add intent');
 assert.equal(immediate.notice,'已提交收藏','A click must immediately acknowledge submission');
 assert.equal(immediate.busy,'false');
 const feedbackMs=Date.now()-clickStart;
 await click(p); // Reverse immediately, without waiting for server checks.
 assert.equal(await c.eval(p,`${button}.classList.contains('active')`),false);
 await click(p); // Final intent wins; intermediate clicks are coalesced.
 assert.equal(await c.eval(p,`${button}.classList.contains('active')`),true);
 releaseFirstWrite();
 await untilWriteCount(1);
 assert.equal(await c.eval(p,`${root}.querySelector('.notice')?.textContent`),'已收藏');
 assert.deepEqual(writes,[{folderId:'20',active:true,accepted:true}]);
 await until(detail,`${detailButton}.classList.contains('active')`);
 // Cancel from the second page, with a real detail-button click.
 await c.send('Page.bringToFront',{},detail.sessionId);
 const removeStart=Date.now();await click(detail,detailButton);
 assert.equal(await c.eval(detail,`${detailButton}.classList.contains('active')`),false);
 assert.equal(await c.eval(detail,`${root}.querySelector('.notice')?.textContent`),'已提交取消');
 const removeFeedbackMs=Date.now()-removeStart;
 await untilWriteCount(2);
 assert.equal(await c.eval(detail,`${root}.querySelector('.notice')?.textContent`),'已取消收藏');
 await c.send('Page.bringToFront',{},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:70,y:100},p.sessionId);
 await until(p,`${button}.classList.contains('visible') && !${button}.classList.contains('active')`);
 assert.deepEqual(writes.slice(0,2),[{folderId:'20',active:true,accepted:true},{folderId:'20',active:false,accepted:true}]);
 // Failure rolls back rather than pretending success or silently ignoring input.
 await c.send('Page.bringToFront',{},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:70,y:100},p.sessionId);
 rejectNextWrite=true;await click(p);
 assert.equal(await c.eval(p,`${button}.classList.contains('active')`),true);
 await until(p,`${button}?.title.includes('B站暂时限制')`);
 assert.equal(await c.eval(p,`${button}.classList.contains('active')`),false);
 assert.match(await c.eval(p,`${root}.querySelector('.notice')?.textContent`),/B站暂时限制/);
 assert.equal(writes.length,3,'A failed write is never automatically retried');
 // Explicit retry is permitted immediately: old persisted cooldown is ignored.
 rejectNextWrite=false;await click(p);await untilWriteCount(4);
 assert.equal(await c.eval(p,`${button}.classList.contains('active')`),true);
 assert.equal(await c.eval(p,`${root}.querySelector('.notice')?.textContent`),'已收藏');
 assert.equal(writes.filter(w=>w.accepted).length,3);
 assert.equal(requests.filter(r=>r.path==='/x/web-interface/nav').length,0);
 assert.equal(requests.filter(r=>r.path==='/x/v3/fav/folder/created/list').length,2,'Only initial page reads, no per-click state preflight');
 await until(detail,`${detailButton}.classList.contains('active')`);
 await wait(2600);
 assert.equal(await c.eval(p,`${button}.classList.contains('active')`),true,'A slow stale read must not repaint the completed action');
 const postStartMs=requests.find(r=>r.method==='POST').at-clickStart;
 assert(feedbackMs<100,'Immediate color and notice target <100ms');
 assert(postStartMs<100,'Prepared click must start POST without artificial waiting');
 assert.deepEqual(errors,[]);
 // Stop the actual worker while the cover page is backgrounded. A mutation
 // on the detail page then has no live port to that cover. Recovery must replay
 // the session cache instead of doing any Bilibili state request.
 await c.send('Page.bringToFront',{},detail.sessionId);
 const versions=new Map();const onWorker=e=>{const m=JSON.parse(e.data);if(m.method==='ServiceWorker.workerVersionUpdated')for(const v of m.params.versions)versions.set(v.versionId,v);};
 c.socket.addEventListener('message',onWorker);
 try{
  await c.send('ServiceWorker.enable',{},ctrl.sessionId);
  let worker;const deadline=Date.now()+5000;
  while(Date.now()<deadline){worker=[...versions.values()].find(v=>v.scriptURL===`chrome-extension://${id}/background.js`&&v.runningStatus==='running');if(worker)break;await wait(50);}
  assert(worker,'Loaded worker must be observable');
  await c.send('ServiceWorker.stopWorker',{versionId:worker.versionId},ctrl.sessionId);
  await wait(150);
  const readsBefore=requests.filter(r=>r.path==='/x/v3/fav/folder/created/list').length;
  await click(detail,detailButton);await untilWriteCount(5);
  assert.equal(await c.eval(detail,`${detailButton}.classList.contains('active')`),false);
  await c.send('Page.bringToFront',{},p.sessionId);
  await c.eval(p,`window.dispatchEvent(new Event('focus'))`);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0},p.sessionId);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:70,y:100},p.sessionId);
  await until(p,`${button}.classList.contains('visible') && !${button}.classList.contains('active')`);
  assert.equal(requests.filter(r=>r.path==='/x/v3/fav/folder/created/list').length,readsBefore,'Reconnection must not poll Bilibili');
  await click(p);await untilWriteCount(6);assert.equal(writes.at(-1).active,true);
  await click(p);await untilWriteCount(7);assert.equal(writes.at(-1).active,false);
 }finally{c.socket.removeEventListener('message',onWorker);}
 const result={version,realMouseClicks:true,mockedNetwork:true,clickDuringRead:'accepted',rapidClicks:'blue-white-blue',successNotices:true,submittedNotices:true,detailCancellation:true,crossTabSynchronization:true,staleReadIgnored:true,firstPostStartMs:postStartMs,firstClickFeedbackMs:feedbackMs,blueRemoveFeedbackMs:removeFeedbackMs,workerStopRecovery:true,reconnectBilibiliReads:0,successfulWrites:writes.filter(w=>w.accepted).length,rejectedWriteAttempts:1,automaticWriteRetries:0,wrongFolderWrites:0,failureRollback:true,immediateExplicitRetry:true,oldCooldownIgnored:true,perClickStatePreflights:0,accountApiPreflights:0,realAccountWrites:0};
 console.log(JSON.stringify(result));
 if(process.env.QFAV_CLICK_SCREENSHOT){const s=await c.send('Page.captureScreenshot',{format:'png'},p.sessionId);await writeFile(process.env.QFAV_CLICK_SCREENSHOT,Buffer.from(s.data,'base64'));}
}finally{for(const p of pages)await c.send('Target.closeTarget',{targetId:p.targetId}).catch(()=>{});c.close();}
