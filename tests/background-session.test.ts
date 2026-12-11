import {afterEach,expect,it,vi} from 'vitest';
const sender={id:'test',url:'https://www.bilibili.com/video/BV1abc/'};
const record={mid:'10',folderId:'20',bvid:'BV1abc',active:true,checkedAt:0};
afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();});
it('restores confirmed state after actual module reinitialization without persisting to local settings',async()=>{
 const session:Record<string,unknown>={};let handler:(m:unknown,s:unknown,r:(v:unknown)=>void)=>unknown;
 const localSet=vi.fn();
 vi.stubGlobal('chrome',{runtime:{id:'test',onConnect:{addListener(){}},onMessage:{addListener(fn:typeof handler){handler=fn;}}},storage:{local:{set:localSet},session:{get:async()=>({...session}),set:async(v:Record<string,unknown>)=>Object.assign(session,v)}}});
 const send=(m:unknown)=>new Promise<unknown>(resolve=>{handler(m,sender,resolve);});
 await import('../src/background/main');await send({type:'QFAV_FAVORITE_CONFIRM',record});
 vi.resetModules();await import('../src/background/main');
 expect(await send({type:'QFAV_FAVORITE_READ',scope:record})).toMatchObject({record:{...record,checkedAt:expect.any(Number)}});
 expect(await send({type:'QFAV_FAVORITE_RESUME'})).toMatchObject({records:[expect.objectContaining({active:true,bvid:record.bvid})]});
 expect(localSet).not.toHaveBeenCalled();
});
