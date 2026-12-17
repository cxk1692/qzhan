// 导出全部数据 (B 端清单第 2b 步, 2026-10-31): the owner takes the whole shop away as one ZIP — a CSV per table and
// one JSON, 卡密 decrypted — never passwords, hashes, sessions or secret settings; owner only, fresh code, logged.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PICTURE_MAX_BYTES, picturesOf, UPLOAD_REF } from "../src/modules/shop_export";
import { ACTION_CATEGORIES } from "../src/core/action_categories";
import { stepUpNeeded } from "../src/auth";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

/** read back what src/zip.ts wrote: name → text */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18), n = buf.readUInt16LE(p + 26), extra = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + n).toString("utf8");
    const start = p + 30 + n + extra;
    out[name] = inflateRawSync(buf.subarray(start, start + size)).toString("utf8");
    p = start + size;
  }
  return out;
}

test("the owner gets every table as CSV and JSON, 卡密 in clear, no secrets", async () => {
  expect((await s.call("adminImportVoucherCodes", { apiKey: OWNER_KEY, specId: 1, codes: [{ code: "EXPORT-CODE-7788" }] })).ok).toBe(true);
  expect((await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 1, email: uniqueEmail(), lookupPassword: "lookup-1234" })).ok).toBe(true);
  s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('turnstile_secret_key', 'TS-SECRET-SHOULD-NOT-LEAK'), ('site_name', '导出测试店')");
  const r = await s.call("adminExportShopData", { apiKey: OWNER_KEY });
  expect([r.ok, r.fileName.endsWith(".zip")]).toEqual([true, true]);
  const files = unzip(Buffer.from(r.dataBase64, "base64"));
  for (const f of ["说明.txt", "全部数据.json", "订单.csv", "卡密.csv", "商品.csv", "规格.csv", "收款方式.csv", "店铺设置.csv"]) expect(Object.keys(files)).toContain(f);
  expect(files["卡密.csv"]).toContain("EXPORT-CODE-7788");
  expect(files["卡密.csv"]!.startsWith("﻿")).toBe(true); // Excel reads it as UTF-8
  const all = Object.values(files).join("\n");
  expect(all).not.toContain("TS-SECRET-SHOULD-NOT-LEAK");
  expect(all).not.toMatch(/lookup_secret_hash|key_hash|password_hash|code_hash/);
  expect(all).not.toContain("$argon2"); // no password or key hashes anywhere
  const json = JSON.parse(files["全部数据.json"]!) as { shop: string; tables: Record<string, unknown[]> };
  expect(json.shop).toBe("导出测试店");
  expect(json.tables["订单"]!.length).toBe(r.counts["订单"]);
  expect(Object.keys(json.tables)).not.toContain("api_keys");
  expect((json.tables["店铺设置"] as { key: string }[]).some((x) => x.key === "turnstile_secret_key")).toBe(false);
  expect(s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'shop.data_exported'").get()).toEqual({ n: 1 });
}, 60_000);

test("only the owner, with a fresh authenticator code; still open when the shop is frozen or closed", async () => {
  const k = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "导出员", scopes: ["export:sensitive", "orders:read"] });
  expect(k.ok).toBe(true);
  const r = await s.call("adminExportShopData", { apiKey: k.plainKey });
  expect([r.ok, r.dataBase64]).toEqual([false, ""]);
  expect(r.reason).toContain("只有店主");
  expect(stepUpNeeded("adminExportShopData", {})).toBe(true);
  expect(ACTION_CATEGORIES.adminExportShopData).toBe("admin_read"); // frozen / closed shops keep reads open (core/plan.ts)
}, 60_000);

// 2026-12-17: the pictures the rows point at go along (图片/<folder>/<name>), so a shop moved to Q站 单店版 keeps them
test("the pictures the shop uses go into the ZIP; nothing outside the upload folders, nothing too big", async () => {
  mkdirSync(join(s.dir, "logos"), { recursive: true });
  mkdirSync(join(s.dir, "payment-assets"), { recursive: true });
  writeFileSync(join(s.dir, "logos", "cover-1-pic.png"), "PNG-BYTES");
  writeFileSync(join(s.dir, "payment-assets", "qr-9.png"), "QR-BYTES");
  writeFileSync(join(s.dir, "logos", "unused.png"), "NOT-USED");
  writeFileSync(join(s.dir, "logos", "big.png"), Buffer.alloc(PICTURE_MAX_BYTES + 1));
  s.db.exec("UPDATE brands SET logo_url = '/logos/cover-1-pic.png' WHERE id = 1");
  s.db.exec("UPDATE brands SET cover_url = '/logos/big.png' WHERE id = 1");
  s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('alipay_qr_url', '/payment-assets/qr-9.png'), ('contact_intro', 'see /logos/../app.db and /logos/missing.png')");
  const r = await s.call("adminExportShopData", { apiKey: OWNER_KEY });
  expect(r.ok).toBe(true);
  const files = unzip(Buffer.from(r.dataBase64, "base64"));
  expect(files["图片/logos/cover-1-pic.png"]).toBe("PNG-BYTES");
  expect(files["图片/payment-assets/qr-9.png"]).toBe("QR-BYTES");
  expect(Object.keys(files).filter((f) => f.startsWith("图片/")).sort()).toEqual(["图片/logos/cover-1-pic.png", "图片/payment-assets/qr-9.png"]);
  expect(r.counts["图片"]).toBe(2);
  expect(files["说明.txt"]).toContain("1 张图片太大");
}, 60_000);

test("a picture name never leaves its folder", () => {
  expect(picturesOf(["/logos/../../etc/passwd", "/logos/.hidden", "/other/x.png"], "/nonexistent").files).toEqual([]);
  expect([..."/logos/a.png /content-assets/b-1.webp /logos/../x".matchAll(UPLOAD_REF)].map((m) => `${m[1]}/${m[2]}`)).toEqual(["logos/a.png", "content-assets/b-1.webp"]);
});
