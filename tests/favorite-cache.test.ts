import { describe, expect, it } from "vitest";
import { FavoriteCache, validFavoriteScope, validConfirmedFavorite } from "../src/shared/favorite-cache";
const scope = { mid: "10", folderId: "20", bvid: "BV1abc" };
describe("ephemeral confirmed favorite cache", () => {
  it("isolates accounts and folders, including confirmed removals", () => {
    const cache = new FavoriteCache();
    cache.remember({ ...scope, active: false, checkedAt: 0 });
    expect(cache.read(scope)?.active).toBe(false);
    expect(cache.read({ ...scope, mid: "11" })).toBeNull();
    expect(cache.read({ ...scope, folderId: "30" })).toBeNull();
  });
  it("expires after one minute and never trusts a sender timestamp", () => {
    let now = 100; const cache = new FavoriteCache(() => now);
    expect(cache.remember({ ...scope, active: true, checkedAt: 999999999 }).checkedAt).toBe(100);
    now += 60_000; expect(cache.read(scope)).toBeNull();
  });
  it("bounds memory to 500 entries", () => {
    const cache = new FavoriteCache();
    for (let i = 0; i < 501; i++) cache.remember({ ...scope, bvid: `BV${i}`, active: true, checkedAt: 0 });
    expect(cache.read({ ...scope, bvid: "BV0" })).toBeNull();
    expect(cache.read({ ...scope, bvid: "BV500" })).not.toBeNull();
  });
  it("rejects malformed relay messages", () => {
    expect(validFavoriteScope(scope)).toBe(true);
    expect(validFavoriteScope({ ...scope, mid: "-1" })).toBe(false);
    expect(validConfirmedFavorite({ ...scope, active: "yes", checkedAt: 0 })).toBe(false);
    expect(validConfirmedFavorite({ ...scope, active: true, checkedAt: NaN })).toBe(false);
  });
});

describe('worker session recovery',()=>{
 it('restores confirmations without extending their one-minute lifetime',()=>{
  let now=100;const first=new FavoriteCache(()=>now);first.remember({...scope,active:false,checkedAt:0});
  now=200;const next=new FavoriteCache(()=>now);next.restore(first.snapshot());expect(next.read(scope)?.checkedAt).toBe(100);
  now=60100;expect(next.read(scope)).toBeNull();expect(next.snapshot()).toEqual([]);
 });
 it('rejects invalid, expired and future session entries',()=>{
  const cache=new FavoriteCache(()=>100000);cache.restore([{...scope,active:true,checkedAt:0},{...scope,active:true,checkedAt:100001},{...scope,folderId:'20,30',active:false,checkedAt:99999}]);expect(cache.snapshot()).toEqual([]);
 });
});
