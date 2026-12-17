// 「Q站」. The new texts ship as
// web/public/legal/terms.md and privacy.md; on aiqq.io they are published as new versions of 服务条款 / 隐私政策 and the 店铺资料
// company name and address follow, by the server itself on start: the old AI基地 admin where 「法律文书」 and 「店铺资料」 live is
// no longer used. Only while the newest version still names the old LLC
// and the setting still holds the old value: once moved (or changed by hand later) nothing here touches them again.
// Never in a hosted shop: its documents and company details are the owner's own.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "../space-sdk";
import { auditRow, now, sq } from "./db";
import { isHostedShop } from "./hosted";

export const OLD_OPERATOR = "STARRY AI AGENT LLC";
export const NEW_COMPANY = "示例经营者（以「Q站」名义经营的英国个人经营者）";
export const NEW_ADDRESS = "1 Example Street, Example Town EX1 1AA, United Kingdom";
const DOCS = ["terms", "privacy"] as const;
const CHANGE_NOTE = "经营者改为 示例经营者（以「Q站」名义经营的英国个人经营者），管辖法律改为英格兰和威尔士；写明 Stripe 收款、跨境传输和退款办法";

/** the 中文版 / English Version sections of a public/legal/*.md file, as the legal page splits them (Legal.tsx legalSection) */
export function legalFileSections(md: string): { zh: string; en: string } | null {
  const text = md.replace(/\r\n/g, "\n");
  const zhAt = text.indexOf("\n## 中文版"), enAt = text.indexOf("\n## English Version");
  if (zhAt < 0 || enAt < zhAt) return null;
  const clean = (s: string) => s.replace(/\n---+\s*$/, "").trim();
  const zh = clean(text.slice(zhAt, enAt).replace(/^\n## 中文版\s*\n/, ""));
  const en = clean(text.slice(enAt).replace(/^\n## English Version\s*\n/, ""));
  return zh && en ? { zh, en } : null;
}

export function syncMainOperator(ctx: Ctx, publicDir: string): { docs: string[]; settings: string[] } {
  const out = { docs: [] as string[], settings: [] as string[] };
  if (isHostedShop()) return out;
  const db = sq(ctx);
  const t = now();
  for (const doc of DOCS) {
    let md = "";
    try { md = readFileSync(join(publicDir, "legal", `${doc}.md`), "utf8"); } catch { continue; }
    const s = legalFileSections(md);
    if (!s || s.zh.includes(OLD_OPERATOR) || !s.zh.includes(NEW_ADDRESS)) continue; // not the new text: leave the database alone
    const last = db.query("SELECT version, body_zh_md, body_en_md FROM legal_documents WHERE doc_type = ? ORDER BY version DESC LIMIT 1").get(doc) as { version: number; body_zh_md: string; body_en_md: string } | null;
    if (!last || !(last.body_zh_md.includes(OLD_OPERATOR) || last.body_en_md.includes(OLD_OPERATOR))) continue;
    db.query("INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'system', ?, ?)")
      .run(doc, last.version + 1, t, s.zh, s.en, CHANGE_NOTE, t, t);
    out.docs.push(`${doc} v${last.version + 1}`);
  }
  const moveSetting = (key: string, value: string, old: (v: string) => boolean) => {
    const row = db.query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null;
    if (!row || !old(row.value)) return;
    if (db.query("UPDATE settings SET value = ? WHERE key = ? AND value = ?").run(value, key, row.value).changes === 1) out.settings.push(key);
  };
  moveSetting("company_legal_name", NEW_COMPANY, (v) => v.includes(OLD_OPERATOR));
  moveSetting("company_address", NEW_ADDRESS, (v) => /wyoming|sheridan/i.test(v));
  if (out.docs.length || out.settings.length) auditRow(ctx, "system", "legal.operator_moved", "legal", out, { operatorType: "system" });
  return out;
}
