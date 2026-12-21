import { afterEach, describe, expect, it, vi } from "vitest";
import { CoverController } from "../src/content/covers";
import { OverlayUi } from "../src/content/overlay";
import type { FavoriteSnapshot } from "../src/shared/types";
import type { FavoriteService } from "../src/content/favorites";
const unknown: FavoriteSnapshot={status:"unknown",active:false,confirmedActive:null,desiredActive:null,revision:0,configured:false,folderTitle:null};
function setup(count=12) {
  vi.useFakeTimers(); vi.stubGlobal("innerHeight",2000);
  vi.stubGlobal("ResizeObserver",class {observe(){} unobserve(){} disconnect(){}});
  vi.stubGlobal("PointerEvent",class extends MouseEvent{});
  let observed!: IntersectionObserverCallback;
  vi.stubGlobal("IntersectionObserver",class {
    constructor(callback:IntersectionObserverCallback){observed=callback;}
    observe(){} unobserve(){} disconnect(){}
  });
  document.body.innerHTML="";
  const links:Array<HTMLAnchorElement>=[];
  for(let i=0;i<50;i++) {
    const a=document.createElement("a"); a.href=`https://www.bilibili.com/video/BV${i}/`;
    const img=document.createElement("img"); const top=i<count?10+i*100:5000+i*100;
    const rect=()=>({x:10,y:top,left:10,top,right:330,bottom:top+90,width:320,height:90,toJSON:()=>({})});
    img.getBoundingClientRect=rect; a.getBoundingClientRect=rect; a.append(img); document.body.append(a);links.push(a);
  }
  const entries=new Map<string,FavoriteSnapshot>();
  const load=vi.fn(async(bvid:string)=>{
    const active=Number(bvid.slice(2))%2===0;
    const snapshot:FavoriteSnapshot={...unknown,status:active?"active":"inactive",active,confirmedActive:active,
      configured:true,folderTitle:"快捷",checkedAt:Date.now()}; entries.set(bvid,snapshot);return snapshot;
  });
  const service={load,snapshot:(bvid:string)=>entries.get(bvid)??unknown,subscribe:()=>()=>{},toggle:vi.fn()} as unknown as FavoriteService;
  const ui=new OverlayUi(), covers=new CoverController(service,ui);covers.start();
  const emit=(indexes:number[])=>observed(indexes.map(i=>({target:links[i]!,isIntersecting:true,intersectionRatio:1})) as unknown as IntersectionObserverEntry[],{} as IntersectionObserver);
  return {links,load,ui,covers,emit,service};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();document.body.innerHTML="";});
describe("bounded visible cover preparation",()=>{
  it("prepares only visible covers in batches of four, then reuses them",async()=>{
    const t=setup();try{
      t.emit(Array.from({length:12},(_,i)=>i));
      await vi.advanceTimersByTimeAsync(299);expect(t.load).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);expect(t.load).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(799);expect(t.load).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);expect(t.load).toHaveBeenCalledTimes(8);
      await vi.advanceTimersByTimeAsync(800);expect(t.load).toHaveBeenCalledTimes(12);
      t.emit(Array.from({length:12},(_,i)=>i));await vi.advanceTimersByTimeAsync(2000);
      expect(t.load).toHaveBeenCalledTimes(12);
      expect(t.load.mock.calls.every(([bvid])=>Number(bvid.slice(2))<12)).toBe(true);
    }finally{t.covers.destroy();t.ui.destroy();}
  });
  it("paints a prepared blue cover synchronously when focused, without waiting for the hover timer",async()=>{
    const t=setup(4);try{
      t.emit([0,1,2,3]);await vi.advanceTimersByTimeAsync(300);
      t.links[0]!.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));
      expect(t.ui.coverButton.classList.contains("active")).toBe(true);
      expect(t.ui.coverButton.querySelector("svg")?.getAttribute("fill")).toBe("#ffffff");
      t.links[1]!.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));
      expect(t.ui.coverButton.classList.contains("active")).toBe(false);
      expect(t.ui.coverButton.querySelector("svg")?.getAttribute("fill")).toBe("none");
      expect(t.load).toHaveBeenCalledTimes(4);
    }finally{t.covers.destroy();t.ui.destroy();}
  });
  it("keeps passive work serial while one read is slow",async()=>{
    const t=setup(4);let finish!:(value:FavoriteSnapshot)=>void;
    t.load.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));try{
      t.emit([0,1,2,3]);await vi.advanceTimersByTimeAsync(1000);expect(t.load).toHaveBeenCalledTimes(1);
      finish({...unknown,status:"inactive",configured:true,confirmedActive:false,checkedAt:Date.now()});
      await vi.advanceTimersByTimeAsync(0);expect(t.load).toHaveBeenCalledTimes(4);
    }finally{t.covers.destroy();t.ui.destroy();}
  });
  it("cancels stale preparation after scrolling or route replacement",async()=>{
    const t=setup(4);let finish!:(value:FavoriteSnapshot)=>void;
    t.load.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));try{
      t.emit([0,1,2,3]);await vi.advanceTimersByTimeAsync(300);
      t.covers.resetRoute();finish({...unknown,status:"inactive",configured:true,confirmedActive:false});
      await vi.advanceTimersByTimeAsync(0);expect(t.load).toHaveBeenCalledTimes(1);
    }finally{t.covers.destroy();t.ui.destroy();}
  });
  it("prepares visible covers again when account or folder preparation is reset",async()=>{
    const t=setup(4);try{
      t.emit([0,1,2,3]);await vi.advanceTimersByTimeAsync(300);expect(t.load).toHaveBeenCalledTimes(4);
      t.covers.resetPreparation();await vi.advanceTimersByTimeAsync(300);expect(t.load).toHaveBeenCalledTimes(8);
    }finally{t.covers.destroy();t.ui.destroy();}
  });
  it("stops a passive batch after the first error, without polling or retrying",async()=>{
    const t=setup(4);t.load.mockResolvedValueOnce({...unknown,status:"error",message:"blocked"});try{
      t.emit([0,1,2,3]);await vi.advanceTimersByTimeAsync(20_000);
      expect(t.load).toHaveBeenCalledTimes(1);
    }finally{t.covers.destroy();t.ui.destroy();}
  });
  it("does not loop on an unconfirmed passive read",async()=>{
    const t=setup(1);try{
      t.load.mockResolvedValue({...unknown,configured:true});
      t.emit([0]);await vi.advanceTimersByTimeAsync(10000);
      expect(t.load).toHaveBeenCalledTimes(1);
    }finally{t.covers.destroy();t.ui.destroy();}
  });
  it("rejects clicks on recycled cards before the scan frame",()=>{
    const t=setup(2);try{
      const link=t.links[0]!;
      link.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));
      link.href="https://www.bilibili.com/video/BV99/";
      t.ui.coverButton.click();
      expect(t.service.toggle).not.toHaveBeenCalled();
      t.links[1]!.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));
      t.ui.coverButton.click();
      expect(t.service.toggle).toHaveBeenCalledWith("BV1",true);
    }finally{t.covers.destroy();t.ui.destroy();}
  });
});
