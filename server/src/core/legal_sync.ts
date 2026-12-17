// The 官网's own 服务条款 / 隐私政策 after the operator move (core/main_operator.ts): a clause changed in web/public/legal/*.md (the
// same text as docs/legal/*.md) is published as a new version by the server itself on start, once: the old AI基地 admin where
// 「法律文书」 lives is no longer used. Each change names a phrase only its new text has; while the newest
// version lacks it and the file has it, the file is published (minor: a change in the owner's favour, no 30 days' notice).
// Never in a hosted shop: its documents are the owner's own.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "../space-sdk";
import { auditRow, now, sq } from "./db";
import { isHostedShop } from "./hosted";
import { legalFileSections, OLD_OPERATOR } from "./main_operator";
import { FEE_REFUND_KEEP_MARKER, FEE_TERMS_MARKER } from "./qzhan_fee";

/** 卖满 N 单再实名 */
export const LEGAL_CHANGES: { doc: "terms" | "privacy"; marker: string; note: string }[] = [
  { doc: "terms", marker: "累计收款达到一定金额（目前是 100 单或 1 万元", note: "3.2 开店：付款后可以直接上架、接单；店铺卖满一定单数或累计收款达到一定金额（目前 100 单或 1 万元，哪个先到算哪个）后完成实名认证；实名前只能用钱直接进店主自己账户的收款方式" },
  { doc: "privacy", marker: "累计收款达到一定金额后（目前是 100 单或 1 万元", note: "实名认证资料：店铺卖满一定单数或累计收款达到一定金额（目前 100 单或 1 万元）后或有需要时，联系你完成实名认证时提供" },
  // 预存 + 按单手续费: the 官网 offers 按单付费 only once the published terms carry FEE_TERMS_MARKER
  { doc: "terms", marker: FEE_TERMS_MARKER, note: "4.2 两种收费：固定月费，或者按成交额收软件服务费；新增 4.8 按单付费（预存 100 元，每单 1%/2%/3%；单次充值和余额上限；开店 30 天内没卖出可退开店预存，每人一次；Q站 停止服务时退还余额；私下收款先通知、听解释，再犯才暂停）；7.4 按单付费的店 30 天没订单先休眠" },
  // 退预存扣的手续费: v12; shops opened under v11 still get it all back (core/qzhan_fee.ts FEE_REFUND_KEEP_MARKER)
  { doc: "terms", marker: FEE_REFUND_KEEP_MARKER, note: "4.8（5）退开店预存：退还时扣除手续费 ¥10（付款通道的手续费和开店期间的服务成本），其余 ¥90 按原付款方式退回；按以前版本开店的仍全额退还" },
  { doc: "privacy", marker: "银行卡指纹", note: "按单付费：Stripe 给的银行卡指纹（只用来认定每人只能退一次开店预存；能退的 30 天过了或店铺删除就删，退过预存的保留 2 年）；每笔已付款订单的订单号和实付金额（计算软件服务费）；每周核对用的汇总数字" },
];

export function syncLegalChanges(ctx: Ctx, publicDir: string): string[] {
  const out: string[] = [];
  if (isHostedShop()) return out;
  const db = sq(ctx);
  for (const doc of [...new Set(LEGAL_CHANGES.map((c) => c.doc))]) {
    let md = "";
    try { md = readFileSync(join(publicDir, "legal", `${doc}.md`), "utf8"); } catch { continue; }
    const s = legalFileSections(md);
    if (!s || s.zh.includes(OLD_OPERATOR)) continue;
    const last = db.query("SELECT version, body_zh_md, body_en_md FROM legal_documents WHERE doc_type = ? ORDER BY version DESC LIMIT 1").get(doc) as { version: number; body_zh_md: string; body_en_md: string } | null;
    if (!last || last.body_zh_md.includes(OLD_OPERATOR)) continue; // the operator move publishes these texts first
    const changes = LEGAL_CHANGES.filter((c) => c.doc === doc && s.zh.includes(c.marker) && !last.body_zh_md.includes(c.marker));
    if (!changes.length || (last.body_zh_md === s.zh && last.body_en_md === s.en)) continue;
    const t = now();
    db.query("INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'system', ?, ?)")
      .run(doc, last.version + 1, t, s.zh, s.en, changes.map((c) => c.note).join("；"), t, t);
    out.push(`${doc} v${last.version + 1}`);
  }
  if (out.length) auditRow(ctx, "system", "legal.clauses_published", "legal", { docs: out }, { operatorType: "system" });
  return out;
}
