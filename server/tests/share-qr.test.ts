// 商品分享 (phase5-share.md): the poster's QR code (web/src/qr.ts, the same file the USDT line
// uses) is read back by an independent decoder written here from the QR specification tables:
// format bits (level M + mask, BCH checked against the published table), function patterns,
// zig-zag data order, block de-interleaving, Reed–Solomon syndromes all zero, byte-mode payload
// equal to the input. No server needed.
import { describe, expect, test } from "bun:test";
import { encodeQr } from "../../web/src/qr";

// level M format strings for masks 0–7 (ISO/IEC 18004 table C.1, after the 0x5412 mask)
const FORMAT_M = ["101010000010010", "101000100100101", "101111001111100", "101101101001011", "100010111111001", "100000011001110", "100111110010111", "100101010100000"];
// alignment centres and level-M blocks [count, total codewords, data codewords] per version (spec tables)
const ALIGN: Record<number, number[]> = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const BLOCKS_M: Record<number, [number, number, number][]> = {
  1: [[1, 26, 16]], 2: [[1, 44, 28]], 3: [[1, 70, 44]], 4: [[2, 50, 32]], 5: [[2, 67, 43]], 6: [[4, 43, 27]], 7: [[4, 49, 31]],
  8: [[2, 60, 38], [2, 61, 39]], 9: [[3, 58, 36], [2, 59, 37]], 10: [[4, 69, 43], [1, 70, 44]],
};
// GF(256) with the QR polynomial 0x11D, by log / antilog tables
const EXP: number[] = [], LOG: number[] = new Array(256).fill(0);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
const gmul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[(LOG[a]! + LOG[b]!) % 255]!);

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function decode(m: boolean[][]): { version: number; mask: number; text: string } {
  const size = m.length;
  const version = (size - 17) / 4;
  expect(Number.isInteger(version) && version >= 1 && version <= 10).toBe(true);
  const at = (x: number, y: number) => m[y]![x]!;
  // finder patterns (7×7 rings) with their light separators
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      expect(at(x, y)).toBe(d !== 2 && d !== 4);
    }
  }
  for (let i = 8; i < size - 8; i++) { expect(at(i, 6)).toBe(i % 2 === 0); expect(at(6, i)).toBe(i % 2 === 0); }
  expect(at(8, size - 8)).toBe(true); // the dark module
  // format: both copies, a valid level-M string
  let f1 = 0, f2 = 0;
  const b1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  b1.forEach(([x, y], i) => { if (at(x!, y!)) f1 |= 1 << i; });
  for (let i = 0; i < 8; i++) if (at(size - 1 - i, 8)) f2 |= 1 << i;
  for (let i = 8; i < 15; i++) if (at(8, size - 15 + i)) f2 |= 1 << i;
  expect(f1).toBe(f2);
  const fs = f1.toString(2).padStart(15, "0");
  const mask = FORMAT_M.indexOf(fs);
  expect(mask).toBeGreaterThanOrEqual(0);
  // which modules carry data
  const fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (x0: number, y0: number, w: number, h: number) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < size && y < size) fn[y]![x] = true; };
  mark(0, 0, 9, 9); mark(size - 8, 0, 8, 9); mark(0, size - 8, 9, 8);
  mark(6, 0, 1, size); mark(0, 6, size, 1);
  const al = ALIGN[version]!;
  for (const ax of al) for (const ay of al) {
    if ((ax === 6 && ay === 6) || (ax === 6 && ay === al[al.length - 1]) || (ax === al[al.length - 1] && ay === 6)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) expect(at(ax + dx, ay + dy)).toBe(Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    mark(ax - 2, ay - 2, 5, 5);
  }
  if (version >= 7) { mark(size - 11, 0, 3, 6); mark(0, size - 11, 6, 3); }
  // zig-zag from the bottom right, two columns at a time, skipping the vertical timing column
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < size; k++) {
      const y = upward ? size - 1 - k : k;
      for (const x of [right, right - 1]) if (!fn[y]![x]) bits.push(at(x, y) !== MASKS[mask]!(x, y) ? 1 : 0);
    }
    upward = !upward;
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  // de-interleave: data codewords column by column, then the error-correction codewords
  const groups = BLOCKS_M[version]!.flatMap(([n, total, data]) => Array.from({ length: n }, () => ({ total, data, d: [] as number[], e: [] as number[] })));
  const totalCw = groups.reduce((a, g) => a + g.total, 0);
  expect(codewords.length).toBe(totalCw);
  let p = 0;
  for (let i = 0; i < Math.max(...groups.map((g) => g.data)); i++) for (const g of groups) if (i < g.data) g.d.push(codewords[p++]!);
  for (let i = 0; i < groups[0]!.total - groups[0]!.data; i++) for (const g of groups) g.e.push(codewords[p++]!);
  // every block: all syndromes zero
  for (const g of groups) {
    const block = [...g.d, ...g.e];
    for (let j = 0; j < g.e.length; j++) {
      let sy = 0;
      for (const c of block) sy = gmul(sy, EXP[j]!) ^ c;
      expect(sy).toBe(0);
    }
  }
  // byte mode payload
  const data = groups.flatMap((g) => g.d);
  const dbits = data.flatMap((c) => Array.from({ length: 8 }, (_, i) => (c >> (7 - i)) & 1));
  const read = (from: number, n: number) => dbits.slice(from, from + n).reduce((a, b) => (a << 1) | b, 0);
  expect(read(0, 4)).toBe(0b0100);
  const cbits = version <= 9 ? 8 : 16;
  const len = read(4, cbits);
  const bytes = Array.from({ length: len }, (_, i) => read(4 + cbits + i * 8, 8));
  return { version, mask, text: new TextDecoder().decode(new Uint8Array(bytes)) };
}

describe("poster QR code reads back", () => {
  const cases = [
    "https://aiqq.io/p/1",
    "https://aiqq.io/r/AB2CD/p/12?l=en",
    "https://shop-share.example.com/r/762/p/123456?l=en",
    `https://aiqq.io/p/9?x=${"a".repeat(120)}`,
    `https://aiqq.io/p/9?x=${"b".repeat(190)}`,
    "https://aiqq.io/p/7 正品保障 · 自动发货",
  ];
  for (const text of cases) {
    test(`${text.slice(0, 48)}… (${text.length} chars)`, () => {
      const r = decode(encodeQr(text));
      expect(r.text).toBe(text);
    });
  }
  test("several versions and masks are exercised; too long is refused", () => {
    const versions = new Set(cases.map((t) => decode(encodeQr(t)).version));
    expect(versions.size).toBeGreaterThanOrEqual(4);
    expect(Math.max(...versions)).toBeGreaterThanOrEqual(8);
    expect(() => encodeQr("x".repeat(400))).toThrow();
  });
});
