// 商品主图 (B 端, 2026-10-31): one picture or GIF per product, every plan. The real type is read from the bytes,
// metadata (GIF comments, XMP) is removed, too big or fake files are refused, and the storefront shows it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isGif, stripGif } from "../src/image_clean";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

// a 1×1 GIF with a comment block ("secret") and an XMP application block
const GIF = Buffer.concat([
  Buffer.from("GIF89a"), Buffer.from([1, 0, 1, 0, 0x80, 0, 0]), Buffer.from([255, 255, 255, 0, 0, 0]),
  Buffer.from([0x21, 0xfe, 6]), Buffer.from("secret"), Buffer.from([0]),
  Buffer.from([0x21, 0xff, 11]), Buffer.from("XMP DataXMP"), Buffer.from([3]), Buffer.from("xyz"), Buffer.from([0]),
  Buffer.from([0x21, 0xff, 11]), Buffer.from("NETSCAPE2.0"), Buffer.from([3, 1, 0, 0, 0]),
  Buffer.from([0x21, 0xf9, 4, 1, 0, 0, 0, 0]),
  Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0]),
  Buffer.from([0x3b]),
]);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");

test("GIF: comments and XMP go, the animation loop block stays; a broken GIF is refused", () => {
  const out = Buffer.from(stripGif(GIF)!);
  expect(isGif(out)).toBe(true);
  expect(out.includes(Buffer.from("secret"))).toBe(false);
  expect(out.includes(Buffer.from("XMP DataXMP"))).toBe(false);
  expect(out.includes(Buffer.from("NETSCAPE2.0"))).toBe(true);
  expect(out[out.length - 1]).toBe(0x3b);
  expect(stripGif(GIF.subarray(0, GIF.length - 6))).toBeNull();
});

describe("the upload", () => {
  let s: TestServer;
  let brandId = 0;
  const up = (args: Record<string, unknown>) => s.call("adminUploadBrandCover", { apiKey: OWNER_KEY, brandId, ...args });
  beforeAll(async () => {
    s = await startServer();
    brandId = (s.db.query("SELECT id FROM brands ORDER BY id LIMIT 1").get() as { id: number }).id;
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("a GIF is saved cleaned and the storefront shows it; a fake or too big file is refused; it can be taken away", async () => {
    const r = await up({ mime: "image/gif", dataBase64: GIF.toString("base64") });
    expect([r.ok, r.url.startsWith("/logos/cover-")]).toEqual([true, true]);
    const saved = readFileSync(join(s.dir, r.url));
    expect(saved.includes(Buffer.from("secret"))).toBe(false);
    const st = await s.call("getStorefront", {});
    expect(st.brands.find((b: { id: number }) => b.id === brandId).coverUrl).toBe(r.url);
    expect((await up({ mime: "image/gif", dataBase64: PNG.toString("base64") })).reason).toContain("只支持");
    expect((await up({ mime: "image/png", dataBase64: Buffer.from("<svg onload=alert(1)>").toString("base64") })).reason).toContain("只支持");
    expect((await up({ mime: "image/png", dataBase64: PNG.toString("base64") })).ok).toBe(true);
    const big = await s.raw("adminUploadBrandCover", { apiKey: OWNER_KEY, brandId, mime: "image/png", dataBase64: Buffer.alloc(3 * 1024 * 1024 + 10).toString("base64") });
    expect(big.ok).toBe(false);
    expect((await up({ clear: true })).ok).toBe(true);
    expect((await s.call("getStorefront", {})).brands.find((b: { id: number }) => b.id === brandId).coverUrl).toBe("");
    expect(s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'product.cover_updated'").get()).toEqual({ n: 3 });
  }, 60_000);
});
