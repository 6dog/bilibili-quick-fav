#!/usr/bin/env node
// Real browser + mouse input. Every Bilibili request is fulfilled locally.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Cdp,wait} from './browser-cdp.mjs';
const version=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
const id=process.env.QFAV_EXTENSION_ID;assert(id);
const c=await Cdp.connect();const pages=[];const requests=[];const errors=[];const results=[];
const videos=[['BV1AuyxzuEnK',117649254259593,true],['BV1kQsp6AEch',117621806604079,false],['BV1en4g6XETQ',117551661062207,true],['BV1ys4y1r7Nb',997795249,false]];
const state=new Map(videos.map(([,aid,active])=>[String(aid),active]));let completed=0,mutations=0;
const root=`document.querySelector('#qfav-extension-root')?.shadowRoot`;
const button=`${root}?.querySelector('.cover-button')`;
function fixture(own=false){
 const list=own?videos.filter(v=>v[2]):videos;
 const card=(bvid,i)=>`<div class="items__item"><div class="bili-video-card"><a class="bili-cover-card" data-cover="${i}" href="https://www.bilibili.com/video/${bvid}/"><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='135'%3E%3Crect width='240' height='135' fill='lightblue'/%3E%3C/svg%3E"></a></div></div>`;
 return `<!doctype html><html><body><style>.grid{display:grid;grid-template-columns:240px 240px;gap:20px;width:500px;margin-top:25px}.bili-cover-card{display:block;width:240px;height:135px}img{width:100%;height:100%}</style><div id="biliMainHeader"><div class="header-avatar-wrap"><a class="header-entry-avatar" href="https://space.bilibili.com/10">账号</a></div></div><div class="grid">${list.map(([bvid],i)=>card(bvid,i)).join('')}</div><div style="margin-top:3000px">${Array.from({length:30},(_,i)=>card('BV17x411w7KC',i+100)).join('')}</div><div id="hidden-cover" style="display:none;position:fixed;top:30px;left:600px">${card(videos[0][0],900)}</div></body></html>`;
}
c.socket.addEventListener('message',async event=>{
 const m=JSON.parse(event.data);if(m.method!=='Fetch.requestPaused')return;
 const {requestId,request}=m.params;
 try{
  const u=new URL(request.url);let body;
  if(u.hostname==='api.bilibili.com'){
   requests.push({path:u.pathname,rid:u.searchParams.get('rid'),method:request.method,at:Date.now(),session:m.sessionId});
   if(u.pathname==='/x/v3/fav/folder/created/list'){
    const rid=u.searchParams.get('rid');assert(state.has(rid),'Off-screen covers must not be prefetched');
    await wait(180);body=JSON.stringify({code:0,data:{count:1,has_more:false,list:[{id:20,title:'快捷',fav_state:Number(state.get(rid)),media_count:2}]}});completed++;
   }else if(u.pathname==='/x/v3/fav/resource/deal'){
    const p=new URLSearchParams(request.postData);assert.equal(p.get('del_media_ids'),'20');assert.equal(p.get('add_media_ids'),null);
    assert.equal(p.get('rid'),String(videos[0][1]));await wait(200);state.set(p.get('rid'),false);mutations++;
    body=JSON.stringify({code:0,data:null});
   }else throw new Error('Unexpected request: '+u.pathname);
  }else body=fixture(u.hostname==='space.bilibili.com'&&u.pathname.startsWith('/10/'));
  const origin=request.headers.Origin||request.headers.origin||'https://'+u.hostname;
  await c.send('Fetch.fulfillRequest',{requestId,responseCode:200,body:Buffer.from(body).toString('base64'),responseHeaders:[{name:'Content-Type',value:u.hostname==='api.bilibili.com'?'application/json':'text/html'},{name:'Access-Control-Allow-Origin',value:origin},{name:'Access-Control-Allow-Credentials',value:'true'},...u.hostname!=='api.bilibili.com'?[{name:'Set-Cookie',value:'bili_jct=qfav_mock_only; Path=/; Secure; SameSite=Lax'}]:[]]},m.sessionId);
 }catch(error){errors.push(String(error));await c.send('Fetch.failRequest',{requestId,errorReason:'Aborted'},m.sessionId).catch(()=>{});}
});
async function until(p,expr,ms=12000){const end=Date.now()+ms;while(Date.now()<end){if(await c.eval(p,expr))return;await wait(20);}throw new Error('Timed out: '+expr);}
async function hover(p,index){
 await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0},p.sessionId);
 const point=await c.eval(p,`(()=>{const r=document.querySelector('[data-cover="${index}"]').getBoundingClientRect();return {x:r.x+70,y:r.y+70}})()`);
 const start=Date.now();await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point},p.sessionId);
 const info=await c.eval(p,`({visible:${button}.classList.contains('visible'),active:${button}.classList.contains('active'),fill:${button}.querySelector('svg').getAttribute('fill'),bgImage:getComputedStyle(${button}).backgroundImage,background:getComputedStyle(${button}).backgroundColor,busy:${button}.getAttribute('aria-busy')})`);
 return {info,elapsedMs:Date.now()-start};
}
async function click(p){
 const point=await c.eval(p,`(()=>{const r=${button}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
 await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...point},p.sessionId);
 await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,...point},p.sessionId);
}
try{
 const control=await c.page(`chrome-extension://${id}/popup/index.html`);pages.push(control);
 await until(control,`typeof chrome!=='undefined'&&!!chrome.storage?.local`);
 await c.eval(control,`chrome.storage.local.set({'qfav.folder.v2.10':{id:'20',title:'快捷'},'qfav.theme-follow-system.v1':false,'qfav.playback.v2':false})`);
 for(const [label,url,own] of [
  ['home','https://www.bilibili.com/qfav-hover-test',false],['dynamic','https://t.bilibili.com/qfav-hover-test',false],
  ['search','https://search.bilibili.com/qfav-hover-test',false],['other-user-folder','https://space.bilibili.com/99/favlist?fid=30&ftype=create',false],
  ['selected-folder','https://space.bilibili.com/10/favlist?fid=20&ftype=create',true],
 ]){
  const p=await c.page('about:blank');pages.push(p);const startCount=requests.length,completedBefore=completed;
  await c.send('Fetch.enable',{patterns:[{urlPattern:'https://*.bilibili.com/*',requestStage:'Request'}]},p.sessionId);
  await c.send('Page.navigate',{url},p.sessionId);await c.send('Page.bringToFront',{},p.sessionId);
  await until(p,`document.querySelector('#qfav-extension-root')?.dataset.version===${JSON.stringify(version)}`);
  const expected=own?0:4,end=Date.now()+12000;
  if(!own)while(completed-completedBefore<expected&&Date.now()<end)await wait(30);
  await wait(450);assert.equal(completed-completedBefore,expected,'Visible preparation must complete before hovering');
  const preparedCount=requests.length;
  const blue=await hover(p,0);assert.equal(blue.info.active,true,JSON.stringify({label,blue}));assert.equal(blue.info.fill,'#ffffff');assert(blue.info.bgImage.includes('linear-gradient'));assert.equal(blue.info.busy,'false');
  let clear=null;
  if(!own){clear=await hover(p,1);assert.equal(clear.info.active,false);assert.equal(clear.info.fill,'none');assert.equal(clear.info.bgImage,'none');}
  else{
   await click(p);assert.equal(await c.eval(p,`${button}.classList.contains('active')`),false);
   await until(p,`${root}.querySelector('.notice')?.textContent==='已取消收藏'`);
   clear=await hover(p,0);assert.equal(clear.info.active,false);assert.equal(clear.info.fill,'none');assert.equal(clear.info.bgImage,'none');
   const another=await hover(p,1);assert.equal(another.info.active,true,'Removing one cover must not change another');
  }
  if(label==='home'){
   assert.equal(await c.eval(p,`document.querySelector('#hidden-cover img').complete`),true);
   await c.eval(p,`document.querySelector('#hidden-cover').style.display='block'`);
   const revealed=await hover(p,900);assert.equal(revealed.info.visible,true,'Loaded cover revealed by CSS must register on first hover');assert.equal(revealed.info.active,true,'Revealed cover must reuse the known blue state');
  }
  await wait(250);
  assert.equal(requests.length-preparedCount,own?1:0,'Prepared hover must not issue another read');
  assert(blue.elapsedMs<100&&clear.elapsedMs<100,'Prepared colors must render in <100ms');
  results.push({page:label,visibleCovers:own?2:4,offscreenCovers:30,initialStateReads:requests.slice(startCount).filter(r=>r.method==='GET').length,blueHoverMs:blue.elapsedMs,transparentHoverMs:clear.elapsedMs,extraHoverReads:0});
  await c.send('Target.closeTarget',{targetId:p.targetId});
 }
 assert.deepEqual(errors,[]);assert.equal(mutations,1);assert(requests.every(r=>r.path!=='/x/web-interface/nav'));
 console.log(JSON.stringify({version,pages:results,allCoverSurfaces:true,hiddenCoverFirstHover:true,transparentUncollected:true,selectedFolderCancel:true,simulatedWrites:mutations,realAccountWrites:0}));
}finally{for(const p of pages)await c.send('Target.closeTarget',{targetId:p.targetId}).catch(()=>{});c.close();}
