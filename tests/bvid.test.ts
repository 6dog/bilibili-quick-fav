import { describe, expect, it } from "vitest";
import { aidFromBvid } from "../src/shared/bvid";

describe("local video ID conversion", () => {
  // These pairs were independently returned by Bilibili's live APIs.
  it.each([
    ["BV1AuyxzuEnK", 117649254259593],
    ["BV1kQsp6AEch", 117621806604079],
    ["BV1en4g6XETQ", 117551661062207],
    ["BV1ys4y1r7Nb", 997795249],
    ["BV17x411w7KC", 170001],
  ])("decodes %s without losing 51-bit IDs", (bvid, aid) => {
    expect(aidFromBvid(bvid)).toBe(aid);
  });

  it.each(["", "BV1abc", "BV0000000000", "BV1IIIIIIIII", "BV1中文测试不正确码", "BV1AuyxzuEnK/", "BV1FFFFFFFFF"])("rejects malformed or noncanonical input %s", (value) => {
    expect(aidFromBvid(value)).toBeNull();
  });
});
