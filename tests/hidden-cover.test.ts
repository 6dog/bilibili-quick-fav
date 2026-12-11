import {afterEach,expect,it,vi} from 'vitest';
import {CoverController} from '../src/content/covers';
import {OverlayUi} from '../src/content/overlay';
import type {FavoriteService} from '../src/content/favorites';
afterEach(()=>{vi.unstubAllGlobals();document.body.innerHTML='';});
it('registers a loaded cover revealed by CSS on the first real pointer/focus event',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
 vi.stubGlobal('PointerEvent',class extends MouseEvent{});
 const snapshot={status:'active',active:true,configured:true,confirmedActive:true,desiredActive:null,revision:0,folderTitle:'快捷'};
 const service={snapshot:()=>snapshot,load:vi.fn(async()=>snapshot),subscribe:(_b:string,fn:Function)=>{fn(snapshot);return()=>{};}} as unknown as FavoriteService;
 const a=document.createElement('a');a.href='https://www.bilibili.com/video/BV1abc/';const img=document.createElement('img');a.append(img);document.body.append(a);let shown=false;
 const rect=()=>({x:0,y:0,left:0,top:0,right:shown?320:0,bottom:shown?180:0,width:shown?320:0,height:shown?180:0,toJSON:()=>({})});a.getBoundingClientRect=rect;img.getBoundingClientRect=rect;
 const ui=new OverlayUi(),covers=new CoverController(service,ui);
 try{covers.start();shown=true;a.className='revealed';a.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));expect(ui.coverButton.classList.contains('visible')).toBe(true);expect(ui.coverButton.classList.contains('active')).toBe(true);expect(service.load).not.toHaveBeenCalled();}finally{covers.destroy();ui.destroy();}
});
