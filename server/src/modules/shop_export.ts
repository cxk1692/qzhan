// 导出全部数据 (B 端清单第 2b 步, 2026-10-31): the owner can take the shop's own data away at any time — orders,
// products, 卡密 (decrypted: they are the owner's), agents, wholesalers, coupons, legal texts and consents, settings —
// as one ZIP with a CSV per table (opens in Excel) and the same in one JSON file. Owner only, with a fresh
// authenticator code (auth.ts STEP_UP_ACTIONS); every export is in the audit log.
// Never in it: passwords, key and secret hashes, sessions, tokens, sealed values, the secret settings.
import { audit, checkScope } from "../actions";
import { siteName } from "../core/brand";
import { sq } from "../core/db";
import { secretSettingKeys } from "../core/settings_registry";
import { defineAction, z } from "../space-sdk";
import { decryptVoucherCode } from "../voucher_crypto";
import { zipFiles } from "../zip";
import { CF_SECRET_KEYS } from "./agent_domains";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { publicDir } from "./restored_admin";

/** table → the file name the owner sees */
export const EXPORT_TABLES: [string, string][] = [
  ["orders", "订单"], ["carts", "购物车"], ["payments", "付款单"], ["payment_items", "付款单明细"], ["payment_proofs", "付款凭证"],
  ["refund_records", "退款"], ["order_delivery_confirms", "确认收货"],
  ["categories", "分类"], ["brands", "商品"], ["specs", "规格"], ["fulfillment_methods", "发货方式"], ["payment_methods", "收款方式"],
  ["spec_payment_methods", "规格的收款方式"], ["spec_fulfillment_methods", "规格的发货方式"], ["fulfillment_options", "规格发货选项"], ["payment_options", "规格收款选项"],
  ["voucher_pools", "卡密库"], ["voucher_codes", "卡密"],
  ["coupons", "优惠券"], ["coupon_redemptions", "优惠券使用记录"],
  ["agents", "合作伙伴"], ["agent_spec_prices", "合作价格"], ["agent_children", "下级合作伙伴"], ["agent_branding", "合作伙伴店铺"],
  ["agent_settlements", "合作结算"], ["agent_commissions", "合作佣金"], ["settlements", "结算单"], ["settlement_items", "结算明细"],
  ["wholesalers", "批发商"], ["wholesaler_spec_prices", "批发价"], ["wholesaler_ledger", "批发商流水"], ["wholesaler_orders", "批发订单"],
  ["gpt_subscriptions", "GPT代充订单"],
  ["articles", "文章"], ["legal_documents", "法律文书"], ["legal_consents", "顾客同意记录"], ["contact_methods", "联系方式"], ["terms", "页面文字"],
  ["blacklist", "黑名单"], ["audit_log", "后台操作记录"],
];
/** columns that never leave the shop, whatever the table */
export const HIDDEN_COLUMN = /(hash|secret|password|passwd|token|_enc$|^enc_|api_?key|private|session|cookie|totp|pepper)/i;
/** columns holding a 卡密 or delivered content, stored sealed with the voucher key */
const SEALED: Record<string, string[]> = { voucher_codes: ["code"], orders: ["delivery_credential"] };

/** uploaded pictures (商品图、Logo、收款码、文章和横幅图片) the rows point at: they go into the ZIP under 图片/, so a shop moved to
 *  Q站 单店版 keeps them (2026-12-17). Only names our uploads make, only regular files, each and all together capped. */
export const UPLOAD_REF = /\/(logos|agent-logos|payment-assets|agent-assets|activity-assets|content-assets)\/([A-Za-z0-9][A-Za-z0-9_-]{0,120}(?:\.[A-Za-z0-9]{1,8})?)/g;
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;
export const PICTURES_MAX_BYTES = 40 * 1024 * 1024;
export function picturesOf(values: unknown[], dir = publicDir()): { files: { name: string; data: Uint8Array }[]; skipped: number } {
  const seen = new Set<string>();
  for (const v of values) if (typeof v === "string") for (const m of v.matchAll(UPLOAD_REF)) seen.add(`${m[1]}/${m[2]}`);
  const files: { name: string; data: Uint8Array }[] = [];
  let total = 0, skipped = 0;
  for (const rel of [...seen].sort()) {
    const abs = join(dir, rel);
    let size = -1;
    try { const st = lstatSync(abs); if (st.isFile()) size = st.size; } catch { /* gone: nothing to take */ }
    if (size < 0) continue;
    if (size > PICTURE_MAX_BYTES || total + size > PICTURES_MAX_BYTES) { skipped++; continue; }
    files.push({ name: `图片/${rel}`, data: readFileSync(abs) });
    total += size;
  }
  return { files, skipped };
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function toCsv(cols: string[], rows: Record<string, unknown>[]): string {
  return "﻿" + [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n");
}

export async function buildShopExport(ctx: Parameters<typeof sq>[0], at = new Date()): Promise<{ zip: Buffer; counts: Record<string, number> }> {
  const db = sq(ctx);
  const tables: Record<string, Record<string, unknown>[]> = {};
  const counts: Record<string, number> = {};
  const files: { name: string; data: string }[] = [];
  for (const [table, label] of EXPORT_TABLES) {
    const info = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!info.length) continue;
    const cols = info.map((c) => c.name).filter((c) => !HIDDEN_COLUMN.test(c));
    const rows = db.query(`SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM ${table}`).all() as Record<string, unknown>[];
    for (const c of SEALED[table] ?? []) {
      if (!cols.includes(c)) continue;
      for (const r of rows) {
        const v = r[c];
        if (typeof v === "string" && (v.startsWith("enc:") || v.startsWith("plain:"))) r[c] = (await decryptVoucherCode(v)) ?? "（无法解密）";
      }
    }
    tables[label] = rows;
    counts[label] = rows.length;
    files.push({ name: `${label}.csv`, data: toCsv(cols, rows) });
  }
  // settings: everything except the secret ones (write-only in the admin too)
  const hide = new Set([...secretSettingKeys(), ...Object.values(CF_SECRET_KEYS), "turnstile_widgets_json"]);
  const settings = (db.query("SELECT key, value FROM settings ORDER BY key").all() as { key: string; value: string }[]).filter((r) => !hide.has(r.key) && !HIDDEN_COLUMN.test(r.key));
  tables["店铺设置"] = settings;
  counts["店铺设置"] = settings.length;
  files.push({ name: "店铺设置.csv", data: toCsv(["key", "value"], settings) });
  const pics = picturesOf([...Object.values(tables).flatMap((rows) => rows.flatMap((r) => Object.values(r)))]);
  counts["图片"] = pics.files.length;
  const readme = `${siteName(ctx)} 的全部数据，导出时间 ${at.toISOString()}。\n每张表一个 CSV（用 Excel 打开），「全部数据.json」里是同样的内容。\n${pics.files.length ? `「图片」文件夹里是店里用到的 ${pics.files.length} 张图片（商品图、Logo、收款码这类）。\n` : ""}${pics.skipped ? `另有 ${pics.skipped} 张图片太大，没有放进来。\n` : ""}卡密和发货内容是解密后的明文：请妥善保管这个文件，不要发给别人。\n不包含：密码、钥匙、会话和各种密钥。\n`;
  return {
    zip: zipFiles([{ name: "说明.txt", data: readme }, { name: "全部数据.json", data: JSON.stringify({ shop: siteName(ctx), exportedAt: at.toISOString(), tables }, null, 1) }, ...files, ...pics.files], at),
    counts,
  };
}

export const ShopExportActions = {
  adminExportShopData: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), fileName: z.string(), dataBase64: z.string(), counts: z.record(z.string(), z.number()) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "export:sensitive", "adminExportShopData");
      if (!auth.ok) return { ok: false, reason: auth.reason, fileName: "", dataBase64: "", counts: {} };
      if (!auth.caller.isOwner) return { ok: false, reason: "forbidden: 只有店主能导出全部数据", fileName: "", dataBase64: "", counts: {} };
      const at = new Date();
      const { zip, counts } = await buildShopExport(ctx, at);
      await audit(ctx, auth.caller.operatorType, "shop.data_exported", "shop", { counts, bytes: zip.length }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      const stamp = at.toISOString().slice(0, 16).replace(/[-:T]/g, "");
      return { ok: true, reason: "ok", fileName: `shop-data-${stamp}.zip`, dataBase64: zip.toString("base64"), counts };
    },
  }),
};
