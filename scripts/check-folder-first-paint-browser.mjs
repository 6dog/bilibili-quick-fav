#!/usr/bin/env node
// All responses are local fixtures. Simulates the native site's late list fetch.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Cdp,wait} from './browser-cdp.mjs';
const version=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version,id=process.env.QFAV_EXTENSION_ID;
assert(id);const c=await Cdp.connect(),pages=[],requests=[],errors=[];let completed=0;
const videos=[['BV1AuyxzuEnK',117649254259593],['BV1kQsp6AEch',117621806604079],['BV1en4g6XETQ',117551661062207],['BV1ys4y1r7Nb',997795249]];
const cards=videos.map(([bvid],i)=>`<div class="bili-video-card"><a data-card="${i}" href="https://www.bilibili.com/video/${bvid}/"><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='100'%3E%3C/svg%3E"></a></div>`).join('');
const html=`<!doctype html><html><body><style>#native-list{display:grid;grid-template-columns:200px 200px;gap:20px;margin-top:40px}a[data-card],img{display:block;width:200px;height:100px}</style><div id="biliMainHeader"><div class="header-avatar-wrap"><a class="header-entry-avatar" href="https://space.bilibili.com/10">账号</a></div></div><main id="native-list">B站列表正在加载</main><script>window.nativeTiming={};setTimeout(async()=>{await fetch('https://api.bilibili.com/x/v3/fav/resource/list?media_id=30',{credentials:'include'});document.querySelector('#native-list').innerHTML=${JSON.stringify(cards)};window.nativeTiming.inserted=Date.now();requestAnimationFrame(()=>{window.nativeTiming.painted=Date.now();});},700);</script></body></html>`;
c.socket.addEventListener('message',async event=>{const m=JSON.parse(event.data);if(m.method!=='Fetch.requestPaused')return;const {requestId,request}=m.params;
 try{const u=new URL(request.url);let body=html;
  if(u.hostname==='api.bilibili.com'){
   assert.equal(request.method,'GET','This check must never mutate favorites');requests.push({path:u.pathname,at:Date.now()});
   if(u.pathname==='/x/v3/fav/resource/list'){await wait(450);body=JSON.stringify({code:0,data:{medias:[]}});}
   else if(u.pathname==='/x/v3/fav/folder/created/list'){await wait(50);completed++;body=JSON.stringify({code:0,data:{count:1,has_more:false,list:[{id:20,title:'快捷',fav_state:1,media_count:4}]}});}
   else throw new Error('Unexpected API before list paint: '+u.pathname);
  }
  const origin=request.headers.Origin||request.headers.origin||'https://space.bilibili.com';
  await c.send('Fetch.fulfillRequest',{requestId,responseCode:200,body:Buffer.from(body).toString('base64'),responseHeaders:[{name:'Content-Type',value:u.hostname==='api.bilibili.com'?'application/json':'text/html'},{name:'Access-Control-Allow-Origin',value:origin},{name:'Access-Control-Allow-Credentials',value:'true'}]},m.sessionId);
 }catch(error){errors.push(String(error));await c.send('Fetch.failRequest',{requestId,errorReason:'Aborted'},m.sessionId).catch(()=>{});}
});
async function until(p,expr){const end=Date.now()+12000;while(Date.now()<end){if(await c.eval(p,expr))return;await wait(20);}throw new Error('Timeout: '+expr);}
try{
 const control=await c.page(`chrome-extension://${id}/popup/index.html`);pages.push(control);await until(control,`typeof chrome!=='undefined'&&!!chrome.storage?.local`);
 await c.eval(control,`chrome.storage.local.set({'qfav.folder.v2.10':{id:'20',title:'快捷'},'qfav.theme-follow-system.v1':false,'qfav.playback.v2':false})`);
 const p=await c.page('about:blank');pages.push(p);await c.send('Fetch.enable',{patterns:[{urlPattern:'https://*.bilibili.com/*',requestStage:'Request'}]},p.sessionId);
 await c.send('Page.navigate',{url:'https://space.bilibili.com/99/favlist?fid=30&ftype=create'},p.sessionId);
 await until(p,`document.readyState==='complete'`);
 await wait(300);assert.equal(await c.eval(p,`!!document.querySelector('#qfav-extension-root')`),false,'No overlay or favorite service before native paint');assert.equal(requests.filter(r=>r.path.includes('/created/list')).length,0);assert.equal(await c.eval(p,`document.querySelectorAll('[data-card]').length`),0);
 await until(p,`window.nativeTiming?.painted && document.querySelector('#qfav-extension-root')?.dataset.coverPhase==='ready'`);
 const timing=await c.eval(p,`window.nativeTiming`);const end=Date.now()+10000;while(completed<4&&Date.now()<end)await wait(30);
 assert.equal(completed,4);const extensionReads=requests.filter(r=>r.path.includes('/created/list'));
 assert(extensionReads.every(r=>r.at>=timing.painted),'All extension state reads must follow native paint');assert.equal(requests.filter(r=>r.path.includes('/resource/list')).length,1);
 const point=await c.eval(p,`(()=>{const r=document.querySelector('[data-card="0"]').getBoundingClientRect();return {x:r.x+60,y:r.y+60}})()`);await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point},p.sessionId);
 assert.equal(await c.eval(p,`document.querySelector('#qfav-extension-root').shadowRoot.querySelector('.cover-button').classList.contains('active')`),true);
 assert.deepEqual(errors,[]);console.log(JSON.stringify({version,nativeListPriority:true,prePaintFavoriteRequests:0,nativeListRequests:1,postPaintStateReads:completed,firstStateReadAfterPaintMs:extensionReads[0].at-timing.painted,hoverStillBlue:true,realAccountWrites:0}));
}finally{for(const p of pages)await c.send('Target.closeTarget',{targetId:p.targetId}).catch(()=>{});c.close();}
