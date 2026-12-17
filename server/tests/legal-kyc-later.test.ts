// 卖满 N 单再实名: the 服务条款 3.2 and the 隐私政策's
// 实名认证资料 row say the shop sells at once and the 实名 comes after a set number of orders or a set amount taken (now 100 or
// (「我们会联系你」); aiqq.io publishes the changed public/legal texts as new versions on start, once (core/legal_sync.ts); the
// 官网 pages, the owner manual and the shop's admin follow the 总控台's setting.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LEGAL_CHANGES, syncLegalChanges } from "../src/core/legal_sync";
import { legalFileSections, OLD_OPERATOR } from "../src/core/main_operator";
import type { Ctx } from "../src/space-sdk";
import { PRIVATE_TREE } from "./helpers";

const read = (p: string) => readFileSync(join(import.meta.dir, p), "utf8");
const PUBLIC = join(import.meta.dir, "../../web/public");

describe("the words", () => {
  test.skipIf(!PRIVATE_TREE)("服务条款 3.2 and the 隐私政策 row, both languages, the same in docs/legal and public/legal", () => {
    const zh = read("../../../docs/legal/terms.zh.md"), en = read("../../../docs/legal/terms.en.md");
    expect(zh).toContain("付款后店铺马上开通，可以直接上架商品、接单。店铺卖满一定单数或累计收款达到一定金额（目前是 100 单或 1 万元，哪个先到算哪个，以开店页的说明为准）后，须完成实名认证：我们会联系你");
    expect(zh).toContain("有需要时（例如收到举报），我们也可能请你提前完成。实名认证完成之前，店铺只能使用钱直接进你自己账户的收款方式。");
    expect(zh).not.toContain("店铺须完成实名认证（我们会联系你），在此之前店铺对顾客显示「即将开业」");
    expect(en).toContain("Once your shop has sold a set number of orders or taken a set amount in payments (currently 100 orders or ¥10,000, whichever comes first; the checkout page gives the current numbers), you must complete identity verification: we will contact you");
    expect(en).toContain("Until verification is complete, your shop can only use payment methods that pay straight into your own account.");
    expect(read("../../../docs/legal/privacy.zh.md")).toContain("店铺卖满一定单数或累计收款达到一定金额后（目前是 100 单或 1 万元，哪个先到算哪个）或有需要时，我们联系你完成实名认证，由你提供");
    expect(read("../../../docs/legal/privacy.en.md")).toContain("once your shop has sold a set number of orders or taken a set amount in payments, currently 100 orders or ¥10,000, whichever comes first, or where needed");
    // docs/legal and the published files say the same
    for (const doc of ["terms", "privacy"] as const) {
      const pub = legalFileSections(read(`../../web/public/legal/${doc}.md`))!;
      expect([doc, pub.zh.includes(LEGAL_CHANGES.find((c) => c.doc === doc)!.marker)]).toEqual([doc, read(`../../../docs/legal/${doc}.zh.md`).includes(LEGAL_CHANGES.find((c) => c.doc === doc)!.marker)]);
    }
    for (const c of LEGAL_CHANGES) expect([c.doc, legalFileSections(read(`../../web/public/legal/${c.doc}.md`))!.zh.includes(c.marker)]).toEqual([c.doc, true]);
    // no 代理 in what users read (tests/partner-wording.test.ts covers the pages)
    for (const f of ["terms.zh", "privacy.zh"]) expect(read(`../../../docs/legal/${f}.md`)).not.toContain("代理");
  });

  test("the admin follows the 总控台's setting", () => {
    const bar = read("../../web/src/PlanBar.tsx");
    expect(bar).toContain("请完成实名认证");
    expect(bar).toContain("按服务条款，店铺{kycWhen(d.kycDue ?? 0, d.kycDueYuan ?? 0)}以后（哪个先到算哪个），或者我们请你提前完成时，需要完成实名认证。");
  });
});

describe("published on start (aiqq.io only, once)", () => {
  const make = (zh: string) => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE legal_documents (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_type TEXT, version INTEGER, effective_at INTEGER, body_zh_md TEXT, body_en_md TEXT, change_note TEXT, is_major INTEGER, created_by TEXT, created_at INTEGER, published_at INTEGER)");
    db.exec("CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT, action TEXT, target TEXT, detail_json TEXT, operator_type TEXT, operator_id TEXT, before_json TEXT, after_json TEXT, created_at INTEGER)");
    for (const doc of ["terms", "privacy"]) db.query("INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at) VALUES (?, 9, 1, ?, 'en', '', 0, 'system', 1, 1)").run(doc, zh);
    return { db, ctx: { db: () => ({ $client: db }) } as unknown as Ctx };
  };
  const versions = (db: Database) => db.query("SELECT doc_type, version, is_major, change_note FROM legal_documents WHERE version > 9 ORDER BY doc_type").all() as { doc_type: string; version: number; is_major: number; change_note: string }[];

  test("the newest version without the new words → the file's text as the next version (minor); then nothing more", () => {
    const { db, ctx } = make("旧的条款（示例经营者）");
    expect(syncLegalChanges(ctx, PUBLIC)).toEqual(["terms v10", "privacy v10"]);
    const v = versions(db);
    expect(v.map((r) => [r.doc_type, r.version, r.is_major])).toEqual([["privacy", 10, 0], ["terms", 10, 0]]);
    expect(v.find((r) => r.doc_type === "terms")!.change_note).toContain("卖满一定单数或累计收款达到一定金额");
    // 预存 + 按单手续费: the same start publishes the two ways to pay and the card fingerprint line
    expect(v.find((r) => r.doc_type === "terms")!.change_note).toContain("4.2 两种收费：固定月费，或者按成交额收软件服务费");
    expect(v.find((r) => r.doc_type === "privacy")!.change_note).toContain("银行卡指纹");
    const terms = db.query("SELECT body_zh_md, body_en_md FROM legal_documents WHERE doc_type = 'terms' AND version = 10").get() as { body_zh_md: string; body_en_md: string };
    expect(terms.body_zh_md).toBe(legalFileSections(read("../../web/public/legal/terms.md"))!.zh);
    expect(terms.body_en_md).toContain("Once your shop has sold a set number of orders");
    expect((db.query("SELECT action FROM audit_log").get() as { action: string }).action).toBe("legal.clauses_published");
    expect(syncLegalChanges(ctx, PUBLIC)).toEqual([]); // once
  });

  test("left alone while the newest still names the old operator (that move publishes first), and never in a hosted shop", () => {
    const { db, ctx } = make(`经营者 ${OLD_OPERATOR}`);
    expect(syncLegalChanges(ctx, PUBLIC)).toEqual([]);
    expect(versions(db)).toEqual([]);
    const saved = process.env.SA_HOSTED_SHOP;
    process.env.SA_HOSTED_SHOP = "1";
    try {
      const h = make("店主自己的条款");
      expect(syncLegalChanges(h.ctx, PUBLIC)).toEqual([]);
    } finally {
      if (saved === undefined) delete process.env.SA_HOSTED_SHOP; else process.env.SA_HOSTED_SHOP = saved;
    }
  });
});
