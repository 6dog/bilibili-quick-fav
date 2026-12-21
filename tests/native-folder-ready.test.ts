import {afterEach,describe,expect,it,vi} from 'vitest';
import {isNativeFolderPage,waitForNativeFolderPaint} from '../src/content/native-folder-ready';
import {CoverController} from '../src/content/covers';
import {OverlayUi} from '../src/content/overlay';
import type {FavoriteService} from '../src/content/favorites';
const folder=()=>vi.stubGlobal('location',new URL('https://space.bilibili.com/10/favlist?fid=20&ftype=create'));
function card(){
 const wrap=document.createElement('div');wrap.className='bili-video-card';
 const a=document.createElement('a');a.href='https://www.bilibili.com/video/BV1abc/';const img=document.createElement('img');
 const measure=vi.fn(()=>({x:0,y:0,left:0,top:0,right:320,bottom:180,width:320,height:180,toJSON:()=>({})}));
 img.getBoundingClientRect=measure;a.getBoundingClientRect=measure;a.append(img);wrap.append(a);return {wrap,a,img,measure};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();document.body.innerHTML='';});
describe('native folder gets first paint',()=>{
 it.each(['create','collect'])('recognizes native %s folder routes',type=>{
  expect(isNativeFolderPage(new URL(`https://space.bilibili.com/10/favlist?fid=20&ftype=${type}`))).toBe(true);
  expect(isNativeFolderPage(new URL('https://www.bilibili.com/'))).toBe(false);
 });
 it('waits for native cards, then gives them two frames before resolving',async()=>{
  vi.useFakeTimers();folder();document.body.innerHTML='<div>native loading</div>';const done=vi.fn();const c=new AbortController();
  const ready=waitForNativeFolderPaint(c.signal).then(done);await vi.advanceTimersByTimeAsync(1000);expect(done).not.toHaveBeenCalled();
  const t=card();document.body.append(t.wrap);await vi.advanceTimersByTimeAsync(60);await ready;
  expect(done).toHaveBeenCalledWith(true);expect(t.measure).not.toHaveBeenCalled();
 });
 it('cancels the old folder wait on navigation',async()=>{
  vi.useFakeTimers();folder();const c=new AbortController(),ready=waitForNativeFolderPaint(c.signal);
  c.abort();expect(await ready).toBe(false);document.body.append(card().wrap);await vi.advanceTimersByTimeAsync(100);
 });
 it('falls back for an empty or unsupported folder layout',async()=>{
  vi.useFakeTimers();folder();const ready=waitForNativeFolderPaint(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(8050);expect(await ready).toBe(true);
 });
 it('does not scan, measure or prefetch before native content appears',async()=>{
  vi.useFakeTimers();folder();let observerCalls=0;
  vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
  vi.stubGlobal('IntersectionObserver',class{observe(){observerCalls++;}unobserve(){}disconnect(){}});
  const load=vi.fn(),service={load,snapshot:()=>({status:'unknown',active:false,configured:false,folderTitle:null}),subscribe:()=>()=>{}} as unknown as FavoriteService;
  const ui=new OverlayUi(),covers=new CoverController(service,ui);try{
   covers.start();await vi.advanceTimersByTimeAsync(500);
   expect(ui.host.dataset.coverPhase).toBe('waiting-native-list');expect(observerCalls).toBe(0);expect(load).not.toHaveBeenCalled();
   const t=card();document.body.append(t.wrap);t.img.dispatchEvent(new Event('load',{bubbles:true}));
   expect(t.measure).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(60);
   expect(await covers.whenReady()).toBe(true);expect(t.measure).toHaveBeenCalled();expect(observerCalls).toBe(1);
  }finally{covers.destroy();ui.destroy();}
 });
 it('merges several changes to one cover into one registration per animation frame',async()=>{
  vi.useFakeTimers();vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
  const service={load:vi.fn(),snapshot:()=>({status:'unknown',active:false,configured:false,folderTitle:null}),subscribe:()=>()=>{}} as unknown as FavoriteService;
  const ui=new OverlayUi(),covers=new CoverController(service,ui);try{
   covers.start();const t=card();document.body.append(t.wrap);
   t.img.setAttribute('src','one');t.img.setAttribute('src','two');t.a.href+='?test=one';
   await Promise.resolve();expect(t.measure).not.toHaveBeenCalled();
   await vi.advanceTimersByTimeAsync(20);
   // A registration measures the image and its link once each.
   expect(t.measure).toHaveBeenCalledTimes(2);
  }finally{covers.destroy();ui.destroy();}
 });
 it('skips re-measuring already registered covers on subsequent image loads or src changes',async()=>{
  vi.useFakeTimers();vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
  const service={load:vi.fn(),snapshot:()=>({status:'unknown',active:false,configured:false,folderTitle:null}),subscribe:()=>()=>{}} as unknown as FavoriteService;
  const ui=new OverlayUi(),covers=new CoverController(service,ui);try{
   covers.start();const t=card();document.body.append(t.wrap);
   await vi.advanceTimersByTimeAsync(20);
   const initialCalls=t.measure.mock.calls.length;
   expect(initialCalls).toBe(2);
   t.img.setAttribute('src','lazy-loaded.jpg');
   t.img.dispatchEvent(new Event('load',{bubbles:true}));
   await vi.advanceTimersByTimeAsync(20);
   expect(t.measure).toHaveBeenCalledTimes(initialCalls);
  }finally{covers.destroy();ui.destroy();}
 });
});
