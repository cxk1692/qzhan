// AI基地 已经完全关闭、售后也结束了，Q站 官网、总控台、店铺上不再有它的入口。数据一点不动。
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { legalMarkdownProblem } from "../src/legal_store";
import { LEGAL_TEMPLATES } from "../src/legal_templates";
import { PRIVATE_TREE, startServer, type TestServer } from "./helpers";

const HOSTED = { SA_HOSTED_SHOP: "1", PAY_RETURN_BASE: "https://shop.example" };
const SCRATCH = () => join(process.env.TMPDIR || "/tmp", `aiqq-oldsite-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
const read = (p: string) => readFileSync(join(import.meta.dir, p), "utf8");
const OLD_FILE = "aiqq.io 主站的旧协议";
const putOldLegalFile = (s: TestServer) => { mkdirSync(join(s.dir, "legal"), { recursive: true }); writeFileSync(join(s.dir, "legal", "referral.md"), OLD_FILE); };

describe("a shop's 推广员协议 is the shop's own", () => {
  let s: TestServer;
  beforeAll(async () => { s = await startServer(HOSTED); putOldLegalFile(s); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("the template names the shop's operator, says Q站 only provides the technology, and has none of the old words", () => {
    const { zh, en } = LEGAL_TEMPLATES.referral;
    expect(zh).toContain("经营者：{{company}}");
    expect(zh).toContain("{{tech_provider}} 只提供技术服务，不是推广员计划的一方，不计算、不经手、也不支付提成");
    expect(en).toContain("Operator: {{company}}");
    expect(en).toContain("{{tech_provider}} provides the technology only");
    const all = `${zh}${en}`;
    for (const old of ["AI基地", "aiqq", "主站", "平台方", "STARRY", "Wyoming", "代理"]) expect([old, all.includes(old)]).toEqual([old, false]);
    expect(/agent/i.test(all)).toBe(false);
    expect([legalMarkdownProblem(zh), legalMarkdownProblem(en)]).toEqual(["", ""]);
    // the owner can change these in 后台 › 推广员, so the agreement points at the page instead of repeating a number
    for (const set of ["¥50", "¥2,000", "30 天", "7 天"]) expect([set, zh.includes(set)]).toEqual([set, false]);
  });

  test("a shop has it as version 1, filled in from 店铺资料 when shown", async () => {
    let r = await s.call("getLegalDocument", { doc: "referral" });
    expect([r.ok, r.version]).toEqual([true, 1]);
    expect(r.bodyZh).toContain("经营者：（未填写）");
    expect(r.bodyZh).toContain("Q站 只提供技术服务");
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('company_legal_name', '小店科技有限公司'), ('support_email', 'help@shop.example')");
    r = await s.call("getLegalDocument", { doc: "referral" });
    expect([r.bodyZh.includes("经营者：小店科技有限公司"), r.bodyEn.includes("Operator: 小店科技有限公司"), r.bodyZh.includes("shop.example"), `${r.bodyZh}${r.bodyEn}`.includes("{{")]).toEqual([true, true, true, false]);
    expect((await s.call("getLegalVersions", {})).versions.referral).toBe(1);
  });

  test("a shop never serves aiqq.io's own legal files; aiqq.io still does", async () => {
    const res = await fetch(`${s.url}/legal/referral.md`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain(OLD_FILE);
    const plain = await startServer();
    try {
      putOldLegalFile(plain);
      const main = await fetch(`${plain.url}/legal/referral.md`);
      expect([main.status, await main.text()]).toEqual([200, OLD_FILE]);
    } finally {
      await plain.stop();
    }
  }, 60_000);

  test("shops opened before get it at their next start, once; an owner's own version is left alone", async () => {
    const copy = SCRATCH();
    s.db.exec("DROP TRIGGER legal_documents_no_delete");
    s.db.exec("DELETE FROM legal_documents WHERE doc_type = 'referral'");
    s.db.exec(`VACUUM INTO '${copy}'`);
    const opened = await startServer(HOSTED, copy);
    try {
      const refs = () => opened.db.query("SELECT version, created_by FROM legal_documents WHERE doc_type = 'referral' ORDER BY version").all() as { version: number; created_by: string }[];
      expect(refs()).toEqual([{ version: 1, created_by: "system" }]);
      opened.db.query("INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at) VALUES ('referral', 2, 1, '店主自己的协议', 'Own', '', 0, 'owner', 1, 1)").run();
      const copy2 = SCRATCH();
      opened.db.exec(`VACUUM INTO '${copy2}'`);
      const again = await startServer(HOSTED, copy2);
      try {
        expect((again.db.query("SELECT version FROM legal_documents WHERE doc_type = 'referral' ORDER BY version").all() as { version: number }[]).map((r) => r.version)).toEqual([1, 2]);
        expect((await again.call("getLegalDocument", { doc: "referral" })).bodyZh).toBe("店主自己的协议");
      } finally {
        await again.stop();
      }
    } finally {
      await opened.stop();
    }
  }, 120_000);

  test("a shop has its own 合作分站协议: the owner is the other party, Q站 is not, and no old words or numbers", async () => {
    const { zh, en } = LEGAL_TEMPLATES.agent;
    expect(zh).toContain("经营者：{{company}}");
    expect(zh).toContain("{{tech_provider}} 只提供技术服务，不是本协议的一方");
    expect(en).toContain("Operator: {{company}}");
    const all = `${zh}${en}`;
    for (const old of ["AI基地", "aiqq", "主站", "平台方", "STARRY", "Wyoming", "代理", "¥1,000", "¥5,000"]) expect([old, all.includes(old)]).toEqual([old, false]);
    expect(/agent/i.test(all)).toBe(false);
    expect([legalMarkdownProblem(zh), legalMarkdownProblem(en)]).toEqual(["", ""]);
    const r = await s.call("getLegalDocument", { doc: "agent" });
    expect([r.ok, r.version, r.bodyZh.includes("{{")]).toEqual([true, 1, false]);
  });

  test("the shop templates cover the AI 客服 and the people in the promoter and partner programmes", () => {
    expect(LEGAL_TEMPLATES.terms.zh).toContain("本站的 AI 客服（如有）由程序自动回答");
    expect(LEGAL_TEMPLATES.terms.en).toContain("AI support assistant");
    expect(LEGAL_TEMPLATES.privacy.zh).toContain("AI 模型服务商");
    expect(LEGAL_TEMPLATES.privacy.zh).toContain("推广员和合作伙伴信息");
    expect(LEGAL_TEMPLATES.privacy.en).toContain("AI model provider");
    expect(LEGAL_TEMPLATES.privacy.en).toContain("Referrers and partners");
  });

  test("a template nobody has changed moves to the new text as a new version, once; an owner's own text is never replaced", async () => {
    const copy = SCRATCH();
    const base = await startServer(HOSTED);
    for (const t of ["legal_documents_no_update", "legal_documents_no_delete"]) base.db.exec(`DROP TRIGGER IF EXISTS ${t}`);
    base.db.exec("UPDATE legal_documents SET body_zh_md = '旧模板' WHERE doc_type = 'terms'");
    base.db.query("INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at) VALUES ('privacy', 2, 1, '店主自己的隐私政策', 'Own', '', 0, 'owner', 1, 1)").run();
    base.db.exec(`VACUUM INTO '${copy}'`);
    await base.stop();
    const opened = await startServer(HOSTED, copy);
    try {
      const rows = (doc: string) => opened.db.query("SELECT version, created_by, is_major FROM legal_documents WHERE doc_type = ? ORDER BY version").all(doc);
      expect(rows("terms")).toEqual([{ version: 1, created_by: "system", is_major: 0 }, { version: 2, created_by: "system", is_major: 0 }]);
      expect((await opened.call("getLegalDocument", { doc: "terms" })).bodyZh).toContain("AI 客服");
      expect(rows("privacy")).toEqual([{ version: 1, created_by: "system", is_major: 0 }, { version: 2, created_by: "owner", is_major: 0 }]);
      expect(rows("refund")).toEqual([{ version: 1, created_by: "system", is_major: 0 }]);
      const copy2 = SCRATCH();
      opened.db.exec(`VACUUM INTO '${copy2}'`);
      const again = await startServer(HOSTED, copy2);
      try {
        expect((again.db.query("SELECT MAX(version) v FROM legal_documents WHERE doc_type = 'terms'").get() as { v: number }).v).toBe(2);
      } finally {
        await again.stop();
      }
    } finally {
      await opened.stop();
    }
  }, 120_000);
});

describe("the 官网's own documents", () => {
  test.skipIf(!PRIVATE_TREE)("AI基地 is gone, after-sales is over, the new clauses are there, and every text passes the legal page check", () => {
    for (const f of ["terms.zh", "terms.en", "privacy.zh", "privacy.en"]) {
      const md = read(`../../../docs/legal/${f}.md`);
      expect([f, md.includes("AI基地"), legalMarkdownProblem(md)]).toEqual([f, false, ""]);
    }
    const zh = read("../../../docs/legal/terms.zh.md");
    expect(zh).toContain("相关订单的售后也已结束");
    expect(zh).toContain("5.5 你须保管好后台账号、密码、验证器和密钥；用你的账号做的操作视为你的操作。你把密钥交给 AI 助手或其他工具的");
    expect(zh).toContain("8.5 货源信息");
    const en = read("../../../docs/legal/terms.en.md");
    expect(en).toContain("after-sales support for those orders has also ended");
    expect(en).toContain("8.5 Supply information");
    expect(read("../../web/src/Legal.tsx")).toContain("相关售后也已结束");
  });

  test.skipIf(!PRIVATE_TREE)("the fallback pages hold the current text, not the old retail one", () => {
    for (const doc of ["terms", "privacy"]) {
      const page = read(`../../web/public/legal/${doc}.md`);
      expect(page).toContain(read(`../../../docs/legal/${doc}.zh.md`).trim());
      expect(page).toContain(read(`../../../docs/legal/${doc}.en.md`).trim());
      expect([doc, page.includes("\n## 中文版"), page.includes("\n## English Version"), page.includes("support@aiqq.io")]).toEqual([doc, true, true, false]);
    }
    expect(read("../../web/src/Legal.tsx")).not.toContain("生效日期 ${LEGAL_VERSION}");
  });
});

describe("AI基地 has no way in any more", () => {
  test.skipIf(!PRIVATE_TREE)("总控台 no longer points at the old admin", () => {
    expect(read("../../control/views.ts")).not.toContain("AI基地");
  });

  test("old product share links on aiqq.io go to the 官网 once retail has closed, for people and for link previews", async () => {
    const s = await startServer();
    try {
      await Bun.write(join(s.dir, "index.html"), "<!doctype html><html><head><title>AI基地</title></head><body>app</body></html>");
      s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('share_enabled', '1'), ('retail_closed', '1')");
      const { id } = s.db.query("SELECT id FROM specs WHERE is_sellable = 1 LIMIT 1").get() as { id: number };
      for (const ua of ["Mozilla/5.0", "TelegramBot (like TwitterBot)"]) {
        const res = await fetch(`${s.url}/p/${id}`, { redirect: "manual", headers: { "user-agent": ua } });
        expect([ua, res.status, res.headers.get("location")]).toEqual([ua, 302, "/"]);
      }
    } finally {
      await s.stop();
    }
  }, 60_000);

  test("a shop's share card carries the shop's name", async () => {
    const s = await startServer();
    try {
      s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('share_enabled', '1'), ('site_name', '小店')");
      const { id } = s.db.query("SELECT id FROM specs WHERE is_sellable = 1 LIMIT 1").get() as { id: number };
      const r = await s.call("shareLink", { specId: id });
      expect([r.ok, r.card.siteName]).toEqual([true, "小店"]);
    } finally {
      await s.stop();
    }
  }, 60_000);
});
