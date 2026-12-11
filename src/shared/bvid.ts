// Local BV/AV number conversion, using the published base-58 format.
// Format reference: https://github.com/Colerar/abv/blob/main/src/lib.rs
// BigInt preserves the newer 51-bit video IDs; no network request is needed.
const DIGITS = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";
const HIGH_BIT = 1n << 51n;
const XOR = 23442827791579n;

export function aidFromBvid(bvid: string): number | null {
  if (!/^BV1[0-9A-Za-z]{9}$/.test(bvid)) return null;
  const chars = [...bvid];
  [chars[3], chars[9]] = [chars[9]!, chars[3]!];
  [chars[4], chars[7]] = [chars[7]!, chars[4]!];
  let value = 0n;
  for (const char of chars.slice(3)) {
    const digit = DIGITS.indexOf(char);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  if (value < HIGH_BIT || value >= HIGH_BIT * 2n) return null;
  const aid = (value & (HIGH_BIT - 1n)) ^ XOR;
  return aid > 0n && aid < HIGH_BIT ? Number(aid) : null;
}
