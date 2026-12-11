import {afterEach,describe,expect,it,vi} from 'vitest';
import {RuntimeFavoriteSync} from '../src/content/favorite-sync';
import {FavoriteService} from '../src/content/favorites';
import {BiliApi} from '../src/content/api';
import {SettingsRepository} from '../src/shared/settings';
const record={mid:'10',folderId:'20',bvid:'BV1abc',active:true,checkedAt:Date.now()};
function event<T>(){const listeners=new Set<(value:T)=>void>();return{addListener:(fn:(value:T)=>void)=>listeners.add(fn),fire:(value:T)=>{for(const fn of listeners)fn(value);}};}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();document.body.innerHTML='';});
describe('relay reconnect without Bilibili polling',()=>{
 it.each(['focus','cached-hover'])('reconnects before the %s shortcut and replays a missed confirmation',async mode=>{
  let missed=false;const ports:ReturnType<typeof makePort>[]=[];
  function makePort(){return{onMessage:event<unknown>(),onDisconnect:event<void>(),disconnect(){this.onDisconnect.fire();}};}
  const sendMessage=vi.fn(async(message:{type:string})=>message.type==='QFAV_FAVORITE_RESUME'?{records:missed?[record]:[]}:{record:null});
  vi.stubGlobal('chrome',{runtime:{connect:()=>{const p=makePort();ports.push(p);return p;},sendMessage}});
  document.body.innerHTML='<div id="biliMainHeader"><div class="header-avatar-wrap"><a class="header-entry-avatar" href="https://space.bilibili.com/10"></a></div></div>';
  const api=new BiliApi();vi.spyOn(api,'getViewerMid').mockResolvedValue('10');vi.spyOn(api,'getAid').mockResolvedValue(99);const read=vi.spyOn(api,'getFolderState').mockResolvedValue(false);const post=vi.spyOn(api,'setFolderState').mockResolvedValue();
  const settings=new SettingsRepository();vi.spyOn(settings,'getFolder').mockResolvedValue({id:'20',title:'快捷'});
  const sync=new RuntimeFavoriteSync();const service=new FavoriteService(api,settings,{showNotice(){},chooseFolder:async()=>null},sync);
  await service.load(record.bvid);expect(service.snapshot(record.bvid).active).toBe(false);
  missed=true;record.checkedAt=Date.now()+1;ports[0]!.onDisconnect.fire();
  if(mode==='focus')await service.refreshOnFocus();else await service.load(record.bvid);expect(ports).toHaveLength(2);expect(service.snapshot(record.bvid).active).toBe(true);
  await service.load(record.bvid);expect(read).toHaveBeenCalledTimes(1);
  await service.toggle(record.bvid,!service.snapshot(record.bvid).active);expect(post).toHaveBeenCalledWith(99,'20',false);
  const n=sendMessage.mock.calls.filter(([m])=>m.type==='QFAV_FAVORITE_RESUME').length;await service.refreshOnFocus();expect(sendMessage.mock.calls.filter(([m])=>m.type==='QFAV_FAVORITE_RESUME')).toHaveLength(n);
 });
 it('does not replay a resume response from a disconnected port',async()=>{
  const p={onMessage:event<unknown>(),onDisconnect:event<void>()};let reply!:(v:unknown)=>void;
  vi.stubGlobal('chrome',{runtime:{connect:()=>p,sendMessage:()=>new Promise(r=>{reply=r;})}});
  const sync=new RuntimeFavoriteSync(),fn=vi.fn();sync.subscribe(fn);const pending=sync.resume();p.onDisconnect.fire();reply({records:[record]});await pending;expect(fn).not.toHaveBeenCalled();
 });
});
