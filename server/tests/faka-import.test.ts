// 搬家 from 异次元发卡 / 独角数卡 Next (modules/faka_import.ts): their database backup — a MySQL dump, a SQLite file, a PostgreSQL dump —
// becomes categories, products, specs and the unsold 卡密 of a new 单店版 shop, through the shop's own actions; nothing else comes along,
// and a failure halfway takes out what was made.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stepUpNeeded } from "../src/auth";
import { ACTION_CATEGORIES } from "../src/core/action_categories";
import { FAKA_MAX_UNPACKED, FAKA_MAX_ZIP_FILES, readFakaBackup, readSqlDump, writeFaka, type FakaData } from "../src/modules/faka_import";
import type { Ctx } from "../src/space-sdk";
import { zipFiles } from "../src/zip";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const SELF = { SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1", SA_SHOP_ID: "self", PAY_RETURN_BASE: "https://shop.example" };

// what mysqldump writes (宝塔's 备份): no column list, the column order from CREATE TABLE, \-escapes in strings
const ACG = String.raw`-- MySQL dump 10.13  Distrib 8.0.36
DROP TABLE IF EXISTS ` + "`acg_category`" + String.raw`;
CREATE TABLE ` + "`acg_category`" + String.raw` (
  ` + "`id` int unsigned NOT NULL AUTO_INCREMENT COMMENT '主键id',\n  `name` varchar(255) NOT NULL,\n  `sort` smallint unsigned NOT NULL DEFAULT '0',\n  `owner` int unsigned NOT NULL DEFAULT '0',\n  `status` tinyint unsigned NOT NULL DEFAULT '0',\n  `pid` int unsigned DEFAULT NULL,\n  PRIMARY KEY (`id`),\n  KEY `owner` (`owner`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n" +
  "INSERT INTO `acg_category` VALUES (1,'AI 会员',0,0,1,NULL),(2,'分站自己的',0,7,1,NULL);\n" +
  "CREATE TABLE `acg_commodity` (\n  `id` int unsigned NOT NULL AUTO_INCREMENT,\n  `category_id` int unsigned NOT NULL,\n  `name` varchar(255) NOT NULL,\n  `description` text,\n  `price` decimal(10,2) NOT NULL,\n  `user_price` decimal(10,2) NOT NULL,\n  `status` tinyint NOT NULL,\n  `owner` int unsigned NOT NULL DEFAULT '0',\n  `code` varchar(255) NOT NULL,\n  `delivery_way` tinyint NOT NULL,\n  `shared_id` int unsigned DEFAULT NULL,\n  `widget` text,\n  `config` text,\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `code` (`code`),\n  CONSTRAINT `c1` FOREIGN KEY (`category_id`) REFERENCES `acg_category` (`id`)\n) ENGINE=InnoDB;\n" +
  "INSERT INTO `acg_commodity` VALUES (1,1,'ChatGPT Plus 月卡','<p>自动发货，\\'秒发\\'</p><br>别问',120.00,110.00,1,0,'AAAA',0,NULL,'[]',''),(2,1,'SuperGrok','',90.00,0.00,1,0,'BBBB',0,NULL,'','[category]\\n月卡=79.9\\n季卡=220\\n'),(3,1,'人工代开','',50.00,45.00,1,0,'CCCC',1,NULL,'[]',''),(4,1,'对接来的','',30.00,0.00,1,0,'DDDD',0,9,'[]',''),(5,2,'分站的商品','',5.00,0.00,1,7,'EEEE',0,NULL,'[]',''),(6,1,'停售的','',8.00,0.00,0,0,'FFFF',0,NULL,'[]','');\n" +
  "CREATE TABLE `acg_card` (\n  `id` int unsigned NOT NULL AUTO_INCREMENT,\n  `owner` int unsigned NOT NULL DEFAULT '0',\n  `commodity_id` int unsigned NOT NULL,\n  `secret` varchar(760) NOT NULL,\n  `status` tinyint unsigned NOT NULL DEFAULT '0',\n  `race` varchar(32) DEFAULT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB;\n" +
  "INSERT INTO `acg_card` VALUES (1,0,1,'PLUS-0001',0,NULL),(2,0,1,'PLUS-0002\\\\x',0,NULL),(3,0,1,'PLUS-SOLD',1,NULL),(4,0,2,'GROK-M-1',0,'月卡'),(5,0,2,'GROK-Q-1',0,'季卡'),(6,0,2,'GROK-OLD',0,'旧种类'),(7,7,5,'SUB-1',0,NULL),(8,0,6,'OFF-1',0,NULL);\n" +
  "INSERT INTO `acg_order` VALUES (1,'buyer@example.com','secret stuff');\n";

// the same shop with one more product that hits the default 禁售词 (反代)
const ACG_HELD = ACG + "INSERT INTO `acg_commodity` VALUES (7,1,'Claude 反代 API','',20.00,0.00,1,0,'GGGG',1,NULL,'[]','');\n";

function djnDb(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "djn-"));
  const db = new Database(join(dir, "dujiao.db"));
  db.exec(`CREATE TABLE categories (id INTEGER PRIMARY KEY, parent_id INTEGER, slug TEXT, name_json JSON, sort_order INTEGER, is_active NUMERIC, deleted_at DATETIME);
    CREATE TABLE products (id INTEGER PRIMARY KEY, category_id INTEGER, slug TEXT, title_json JSON, description_json JSON, price_amount DECIMAL, fulfillment_type TEXT, manual_form_schema_json JSON, is_mapped NUMERIC, is_active NUMERIC, deleted_at DATETIME);
    CREATE TABLE product_skus (id INTEGER PRIMARY KEY, product_id INTEGER, sku_code TEXT, spec_values_json JSON, price_amount DECIMAL, is_active NUMERIC, deleted_at DATETIME);
    CREATE TABLE card_secrets (id INTEGER PRIMARY KEY, product_id INTEGER, sku_id INTEGER, secret TEXT, status TEXT, deleted_at DATETIME);
    INSERT INTO categories VALUES (1, 0, 'ai', '{"zh-CN":"AI 订阅","en-US":"AI"}', 0, 1, NULL), (2, 0, 'gone', '{"zh-CN":"删掉的"}', 0, 1, '2026-01-01');
    INSERT INTO products VALUES (1, 1, 'gpt', '{"zh-CN":"ChatGPT Plus","en-US":"ChatGPT Plus"}', '{"zh-CN":"**自动发货**"}', 120, 'auto', NULL, 0, 1, NULL),
      (2, 1, 'form', '{"zh-CN":"代充"}', NULL, 150, 'manual', '{"fields":[{"key":"email"}]}', 0, 1, NULL),
      (3, 1, 'del', '{"zh-CN":"删掉的商品"}', NULL, 1, 'auto', NULL, 0, 1, '2026-01-01');
    INSERT INTO product_skus VALUES (11, 1, 'm1', '{"时长":"1 个月"}', 125.5, 1, NULL), (12, 1, 'm3', '{"时长":"3 个月"}', 360, 0, NULL), (21, 2, 'd', '{}', 150, 1, NULL);
    INSERT INTO card_secrets VALUES (1, 1, 11, 'GPT-1M-1', 'available', NULL), (2, 1, 11, 'GPT-1M-2', 'used', NULL), (3, 1, 12, 'user@example.com pass123', 'available', NULL), (4, 1, 0, 'GPT-ANY', 'available', NULL), (5, 1, 11, 'GPT-DEL', 'available', '2026-01-01');`);
  db.close();
  const out = readFileSync(join(dir, "dujiao.db"));
  rmSync(dir, { recursive: true, force: true });
  return out;
}
const PG = `--
-- PostgreSQL database dump
--
CREATE TABLE public.products (
    id bigint NOT NULL,
    category_id bigint NOT NULL,
    title_json json NOT NULL,
    price_amount numeric(20,2) DEFAULT 0 NOT NULL,
    fulfillment_type character varying(20) DEFAULT 'manual'::character varying NOT NULL,
    is_mapped boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT false,
    deleted_at timestamp with time zone
);
COPY public.categories (id, name_json, deleted_at) FROM stdin;
1\t{"zh-CN":"会员"}\t\\N
\\.
COPY public.products (id, category_id, title_json, price_amount, fulfillment_type, is_mapped, is_active, deleted_at) FROM stdin;
1\t1\t{"zh-CN":"Netflix\\\\t高级"}\t35.00\tauto\tf\tt\t\\N
\\.
COPY public.product_skus (id, product_id, sku_code, spec_values_json, price_amount, is_active, deleted_at) FROM stdin;
7\t1\tx\t{}\t35.00\tt\t\\N
\\.
INSERT INTO public.card_secrets (id, product_id, sku_id, secret, status, deleted_at) VALUES (1, 1, 7, 'NF-1', 'available', NULL), (2, 1, 7, 'it''s NF-2', 'available', NULL);
`;
const codes = (d: FakaData) => d.products.map((p) => [p.name, p.specs.map((s) => [s.name, s.price, s.active, s.codes])]);

describe("reading the backups", () => {
  test("a mysqldump: column order from CREATE TABLE, escapes, NULL, several rows per INSERT", () => {
    const t = readSqlDump(ACG, (n) => n.startsWith("acg_"));
    expect(t.get("acg_category")).toEqual([{ id: "1", name: "AI 会员", sort: "0", owner: "0", status: "1", pid: null }, { id: "2", name: "分站自己的", sort: "0", owner: "7", status: "1", pid: null }]);
    expect(t.get("acg_commodity")![0]!.description).toBe("<p>自动发货，'秒发'</p><br>别问");
    expect(t.get("acg_commodity")![1]!.config).toBe("[category]\n月卡=79.9\n季卡=220\n");
    expect(t.get("acg_card")![1]!.secret).toBe("PLUS-0002\\x");
    expect(t.has("acg_order")).toBe(false); // no CREATE TABLE and no column list: nothing to read it by (and the import never asks for it)
  });
  test("异次元: the shop's own goods, 种类 as specs, unsold cards by 种类; 分站 goods, orders and sold cards stay behind", () => {
    const d = readFakaBackup(Buffer.from(ACG)) as FakaData;
    expect(d.kind).toBe("acg");
    expect(d.categories).toEqual(["AI 会员"]);
    expect(codes(d)).toEqual([
      ["ChatGPT Plus 月卡", [["默认", 120, true, ["PLUS-0001", "PLUS-0002\\x"]]]],
      ["SuperGrok", [["月卡", 79.9, true, ["GROK-M-1", "GROK-OLD"]], ["季卡", 220, true, ["GROK-Q-1"]]]],
      ["人工代开", [["默认", 50, true, []]]],
      ["对接来的", [["默认", 30, true, []]]],
      ["停售的", [["默认", 8, false, ["OFF-1"]]]],
    ]);
    expect(d.products.map((p) => [p.auto, p.note ?? ""])).toEqual([[true, ""], [true, ""], [false, ""], [false, "docked"], [true, ""]]);
    expect(d.products[0]!.description).toBe("自动发货，'秒发'\n别问");
    expect(d.soldCodes).toBe(1);
    // the same backup gzipped (宝塔) or zipped
    expect(codes(readFakaBackup(Buffer.from(Bun.gzipSync(Buffer.from(ACG)))) as FakaData)).toEqual(codes(d));
    expect(codes(readFakaBackup(zipFiles([{ name: "backup/shop_2026-12-18.sql", data: ACG }])) as FakaData)).toEqual(codes(d));
  });
  test("独角数卡 Next: its SQLite file; SKUs as specs, deleted rows left out, a product-wide 卡密 on the first spec", () => {
    const d = readFakaBackup(djnDb()) as FakaData;
    expect(d.kind).toBe("djn");
    expect(d.categories).toEqual(["AI 订阅"]);
    expect(codes(d)).toEqual([
      ["ChatGPT Plus", [["1 个月", 125.5, true, ["GPT-1M-1", "GPT-ANY"]], ["3 个月", 360, false, ["user@example.com pass123"]]]],
      ["代充", [["默认", 150, true, []]]],
    ]);
    expect(d.products.map((p) => [p.auto, p.note ?? ""])).toEqual([[true, ""], [false, "form"]]);
    expect(d.soldCodes).toBe(1);
  });
  test("独角数卡 Next on PostgreSQL: a pg_dump with COPY and INSERT", () => {
    const d = readFakaBackup(Buffer.from(PG)) as FakaData;
    expect(d.kind).toBe("djn");
    expect(codes(d)).toEqual([["Netflix 高级", [["默认", 35, true, ["NF-1", "it's NF-2"]]]]]);
  });
  test("anything else is said plainly", () => {
    expect(readFakaBackup(Buffer.from("hello"))).toStartWith("bad_backup: 认不出");
    expect(readFakaBackup(Buffer.from("SQLite format 3\0garbage"))).toStartWith("bad_backup:");
    expect(readFakaBackup(zipFiles([{ name: "a.txt", data: "x" }]))).toStartWith("bad_backup: 这个 ZIP 里没有");
  });
  test("a packed file is opened only up to a limit: no unpacking bombs", () => {
    // a .gz that would unpack past the limit is refused, not unpacked
    const bomb = Bun.gzipSync(Buffer.alloc(FAKA_MAX_UNPACKED + 1));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(readFakaBackup(Buffer.from(bomb))).toStartWith("bad_backup: 这个 .gz 解开以后超过 200 MB");
    // the same inside a .zip
    expect(readFakaBackup(zipFiles([{ name: "shop.sql", data: Buffer.alloc(FAKA_MAX_UNPACKED + 1) }]))).toStartWith("bad_backup: ZIP 里的备份解不开");
    // a .zip listing too many files
    const many = Array.from({ length: FAKA_MAX_ZIP_FILES + 1 }, (_, i) => ({ name: `f${i}.txt`, data: "x" }));
    expect(readFakaBackup(zipFiles([{ name: "shop.sql", data: ACG }, ...many]))).toStartWith("bad_backup: 这个 ZIP 里文件太多");
  });
  test("a SQLite file is only read: its own triggers or views never run, nothing is written to it", () => {
    const dir = mkdtempSync(join(tmpdir(), "djn-evil-"));
    const path = join(dir, "evil.db");
    writeFileSync(path, djnDb());
    const db = new Database(path);
    db.exec("CREATE TABLE seen (n INTEGER); CREATE TRIGGER t AFTER INSERT ON products BEGIN INSERT INTO seen VALUES (1); END; CREATE VIEW v AS SELECT * FROM products;");
    db.close();
    const before = readFileSync(path);
    const d = readFakaBackup(before) as FakaData;
    expect(d.products.map((p) => p.name)).toEqual(["ChatGPT Plus", "代充"]);
    expect(readFileSync(path).equals(before)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("a failure halfway takes out what this import made", () => {
  test("only its own rows go, the shop's own stay", async () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE brands (id INTEGER PRIMARY KEY, name TEXT, category_id INTEGER);
      CREATE TABLE specs (id INTEGER PRIMARY KEY, brand_id INTEGER, name TEXT, is_sellable INTEGER); CREATE TABLE voucher_pools (id INTEGER PRIMARY KEY, spec_id INTEGER);
      CREATE TABLE voucher_codes (id INTEGER PRIMARY KEY, spec_id INTEGER, pool_id INTEGER, code TEXT); CREATE TABLE spec_payment_methods (spec_id INTEGER, payment_method_id INTEGER);
      CREATE TABLE payment_methods (id INTEGER PRIMARY KEY, is_active INTEGER, sort_order INTEGER); CREATE TABLE fulfillment_methods (id INTEGER PRIMARY KEY, name TEXT);
      INSERT INTO fulfillment_methods VALUES (1, '自动发卡密'), (2, '人工发货'); INSERT INTO payment_methods VALUES (5, 1, 0);
      INSERT INTO categories VALUES (1, '店里原来的'); INSERT INTO brands VALUES (1, '原来的', 1); INSERT INTO specs VALUES (1, 1, '原来的', 1);`);
    const ctx = { db: () => ({ $client: db }) } as unknown as Ctx;
    let specsMade = 0;
    const run = async (name: string, a: Record<string, any>) => {
      if (name === "adminUpsertCategory") return { ok: true, categoryId: Number(db.query("INSERT INTO categories (name) VALUES (?) RETURNING id").get(a.name)!["id" as never]) };
      if (name === "adminUpsertBrand") return { ok: true, brandId: Number(db.query("INSERT INTO brands (name, category_id) VALUES (?, ?) RETURNING id").get(a.name, a.categoryId)!["id" as never]) };
      if (name === "adminSaveSpec") {
        if (++specsMade === 3) return { ok: false, reason: "boom: 第三个不行" };
        const id = Number(db.query("INSERT INTO specs (brand_id, name, is_sellable) VALUES (?, ?, 1) RETURNING id").get(a.spec.brandId, a.spec.name)!["id" as never]);
        db.query("INSERT INTO spec_payment_methods VALUES (?, 5)").run(id);
        return { ok: true, specId: id };
      }
      if (name === "adminCreateVoucherPool") return { ok: true, poolId: Number(db.query("INSERT INTO voucher_pools (spec_id) VALUES (?) RETURNING id").get(a.specId)!["id" as never]) };
      if (name === "adminImportVoucherCodes") { for (const c of a.codes) db.query("INSERT INTO voucher_codes (spec_id, pool_id, code) SELECT ?, id, ? FROM voucher_pools WHERE spec_id = ?").run(a.specId, c.code, a.specId); return { ok: true }; }
      return { ok: false, reason: "no" };
    };
    const r = await writeFaka(ctx, readFakaBackup(Buffer.from(ACG)) as FakaData, run);
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toMatch(/^import_failed: 没有搬成，已经把这次搬进来的都撤掉了（「SuperGrok 季卡」建不了：boom/);
    const all = (t: string) => db.query(`SELECT * FROM ${t}`).all();
    expect(all("categories")).toEqual([{ id: 1, name: "店里原来的" }]);
    expect(all("brands")).toEqual([{ id: 1, name: "原来的", category_id: 1 }]);
    expect(all("specs")).toEqual([{ id: 1, brand_id: 1, name: "原来的", is_sellable: 1 }]);
    for (const t of ["voucher_pools", "voucher_codes", "spec_payment_methods"]) expect(all(t)).toEqual([]);
  });
});

describe("搬家 into a 单店版 shop", () => {
  let s: TestServer, hosted: TestServer;
  const n = (sql: string, ...p: unknown[]) => (s.db.query(sql).get(...(p as never[])) as { n: number }).n;
  beforeAll(async () => {
    [s, hosted] = await Promise.all([startServer({ ...SELF, VOUCHER_ENCRYPTION_KEY: "33".repeat(32) }), startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "h1" })]);
    expect((await hosted.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await hosted.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true);
  }, 120_000);
  afterAll(async () => { await Promise.all([s?.stop(), hosted?.stop()]); });

  test("the owner only, a fresh code to write, never outside 单店版", async () => {
    expect(ACTION_CATEGORIES.adminImportFakaBackup).toBe("owner_only");
    expect(stepUpNeeded("adminImportFakaBackup", { dryRun: true })).toBe(false);
    expect(stepUpNeeded("adminImportFakaBackup", { dryRun: false })).toBe(true);
    expect((await hosted.call("adminImportFakaBackup", { apiKey: OWNER_KEY, fileBase64: Buffer.from(ACG).toString("base64") })).reason).toStartWith("self_hosted_only");
  }, 30_000);
  test("looking first writes nothing and says what will come and what won't", async () => {
    const r = await s.call("adminImportFakaBackup", { apiKey: OWNER_KEY, fileBase64: Buffer.from(ACG_HELD).toString("base64"), dryRun: true });
    expect([r.ok, r.reason, r.plan.from]).toEqual([true, "ok", "异次元发卡"]);
    expect(r.plan.counts).toEqual({ 分类: 1, 商品: 6, 规格: 7, 卡密: 6 });
    // what the 禁售词 will hold back is named before anything is written, with the word
    expect(r.plan.warnings[0]).toBe("有 1 个商品碰到了禁售词，搬过来先不上架：「Claude 反代 API」（碰到：反代）。改好了再上架，或者到「更多功能 › 安全 › 风控」改禁售词");
    expect(r.plan.warnings.join("\n")).toMatch(/1 个价格带小数[\s\S]*1 个商品是从别家店对接来的[\s\S]*1 张卡密不搬[\s\S]*订单、会员和余额/);
    expect(n("SELECT COUNT(*) n FROM brands")).toBe(0);
  }, 30_000);
  test("moving: products, specs at whole yuan, the cards sealed with this shop's key, off-sale stays off; a second time is refused", async () => {
    const r = await s.call("adminImportFakaBackup", { apiKey: OWNER_KEY, fileBase64: Buffer.from(Bun.gzipSync(Buffer.from(ACG_HELD))).toString("base64"), dryRun: false });
    expect([r.ok, r.reason]).toEqual([true, "ok"]);
    // held by the 禁售词: named, with why, once
    expect(r.plan.warnings.filter((w: string) => w.includes("禁售词"))).toEqual(["有 1 个规格碰到了禁售词，先没上架：「Claude 反代 API · 默认」（碰到：反代）。改好了再上架（禁售词在「更多功能 › 安全 › 风控」里可以改）"]);
    const specs = s.db.query("SELECT b.name brand, s.name spec, s.price_yuan price, s.inventory_mode mode, s.is_sellable on_sale FROM specs s JOIN brands b ON b.id = s.brand_id ORDER BY s.id").all();
    expect(specs).toEqual([
      { brand: "ChatGPT Plus 月卡", spec: "默认", price: 120, mode: "pool", on_sale: 1 },
      { brand: "SuperGrok", spec: "月卡", price: 80, mode: "pool", on_sale: 1 },
      { brand: "SuperGrok", spec: "季卡", price: 220, mode: "pool", on_sale: 1 },
      { brand: "人工代开", spec: "默认", price: 50, mode: "unlimited", on_sale: 1 },
      { brand: "对接来的", spec: "默认", price: 30, mode: "unlimited", on_sale: 1 },
      { brand: "停售的", spec: "默认", price: 8, mode: "pool", on_sale: 0 },
      { brand: "Claude 反代 API", spec: "默认", price: 20, mode: "unlimited", on_sale: 0 },
    ]);
    // the 卡密 never reach the log or the audit
    expect(JSON.stringify(s.db.query("SELECT * FROM audit_log").all())).not.toMatch(/PLUS-0001|GROK-M-1/);
    expect(n("SELECT COUNT(*) n FROM categories WHERE name = 'AI 会员'")).toBe(1);
    expect(n("SELECT COUNT(*) n FROM voucher_codes")).toBe(6);
    const row = s.db.query("SELECT code FROM voucher_codes WHERE code_hash = ?").get(createHash("sha256").update("GROK-OLD").digest("hex")) as { code: string } | null;
    expect(row?.code).toBeTruthy();
    expect(row!.code).not.toContain("GROK-OLD");
    expect(n("SELECT COUNT(*) n FROM audit_log WHERE action = 'shop.data_imported'")).toBe(1);
    const again = await s.call("adminImportFakaBackup", { apiKey: OWNER_KEY, fileBase64: Buffer.from(ACG).toString("base64"), dryRun: true });
    expect(again.reason).toStartWith("shop_not_empty");
  }, 60_000);
});
