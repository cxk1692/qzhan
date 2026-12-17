// USDT amounts as integers only (统一规范 第 5 条: USDT in millionths, "micro").
// On chain a token has its own decimals (18 on BSC, 6 elsewhere): that raw
// integer is "atomic" and is compared as a BigInt, never as a float.

export const MICRO = 1_000_000;
export const CENT_MICRO = 10_000; // 0.01 USDT

export function microToAtomic(micro: number | bigint, decimals: number): bigint {
  const m = BigInt(micro);
  return decimals >= 6 ? m * 10n ** BigInt(decimals - 6) : m / 10n ** BigInt(6 - decimals);
}
/** Floor to millionths (an 18-decimal dust tail is cut off, never rounded up). */
export function atomicToMicro(atomic: bigint, decimals: number): number {
  const m = decimals >= 6 ? atomic / 10n ** BigInt(decimals - 6) : atomic * 10n ** BigInt(6 - decimals);
  return Number(m);
}
export function ceilToCent(micro: number): number {
  return Math.ceil(micro / CENT_MICRO) * CENT_MICRO;
}
/** "12.34" (at least two decimals, never float noise). */
export function fmtUsdt(micro: number): string {
  const neg = micro < 0;
  const m = Math.abs(Math.round(micro));
  const i = Math.floor(m / MICRO);
  let f = String(m % MICRO).padStart(6, "0").replace(/0+$/, "");
  if (f.length < 2) f = f.padEnd(2, "0");
  return `${neg ? "-" : ""}${i}.${f}`;
}
/** "12.345" → 12345000; anything that is not a plain decimal → NaN. */
export function parseUsdt(s: string | number | null | undefined): number {
  const t = String(s ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return NaN;
  const [i, f = ""] = t.split(".");
  return Number(i) * MICRO + Number((f + "000000").slice(0, 6));
}
/** CNY yuan → USDT micro at a rate (CNY per USDT), rounded up to a whole micro. */
export function yuanToMicro(yuan: number, rate: number): number {
  if (!(rate > 0) || !(yuan > 0)) return 0;
  // fen / rate in micro: (fen × 10^4) / rate; done on integers of fen to avoid float drift
  const fen = Math.round(yuan * 100);
  return Math.ceil((fen * 10_000) / rate - 1e-9);
}
