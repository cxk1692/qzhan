// USDT 聚合收款 · 接口 (phase5-usdt.md; 清单第 3、4、5、6 节).
//
// Storefront (customer):
//   usdtChains          the networks a customer can pick (order, labels, fee / time texts)
//   usdtOpenIntent      open the USDT payment of an order / cart / card / GPT order on a network
//   usdtIntentStatus    the payment's state for the page's 5-second poll (by view token, no password)
//   usdtSubmitHint      「我已付款但没变化」: an optional transaction hash, only to find it sooner
//   usdtRequestTopup    「补付差额」 after an underpayment
//   getAllowedMethods   裁决规则 allowedMethods for the checkout (≥ ¥200 → USDT only)
// Admin (「钱 › 收款通道 › USDT」):
//   adminUsdtOverview, adminUsdtSaveChain, adminUsdtRequestAddress (owner + TOTP, 24 h),
//   adminUsdtListDeposits, adminUsdtMatchDeposit, adminUsdtMarkRefunded, adminUsdtIgnoreDeposit,
//   adminUsdtReleaseHeld, adminUsdtReleaseUnderpaid, adminUsdtResetBreaker, adminUsdtScanNow
// Also here: how each sub-order kind takes an engine-confirmed payment (registerUsdtConfirmer)
// and the customer emails (setUsdtMailer). Merged into the action table in server.ts.
import { featureAllowed } from "../core/plan";
import { payIpRefusal } from "../core/pay_ip";
import { and, eq } from "drizzle-orm";
import { audit, brandFor, checkScope, claimPaid, creditWholesalerRecharge, emitEmail, enterPaid, mailLangOf, sendRiskAlert, verifyOrderLookup, verifySecretHash, wholesalerByKey } from "../actions";
import { confirmPayment } from "../core/payments";
import { noteWrongSecret, stepUp } from "../auth";
import * as schema from "../schema";
import { defineAction, z, type Ctx } from "../space-sdk";
import { now, randomId, sq, tx, upsertTodo } from "../core/db";
import type { SubOrderKind, SubOrderRef } from "../core/events";
import { settingValue } from "../core/settings_registry";
import { allowedMethods } from "../core/allowed_methods";
import { USDT_CHAINS, isChainKey, type ChainKey } from "../chain/constants";
import { fmtUsdt, parseUsdt } from "../chain/amounts";
import {
  DEPOSIT_STATUS, addressRows, adminMatchDeposit, chainHead, chainRows, chainsForOwner, engineBreaker, engineCounts, engineOn, engineTick, ignoreDeposit,
  intentStatus, markRefunded, openIntent, paymentOfToken, pendingAddressChanges, registerUsdtConfirmer, releaseHeld, releaseUnderpaid,
  requestAddressChange, requestTopup, resetEngineBreaker, setUsdtMailer, shadowOn, shadowReport, submitHint, WHOLESALER_RECHARGE, type DepositRow, type IntentStatus,
} from "../chain/engine";
import { lastReference } from "../chain/rate_guard";
import { defaultAlertEmail, isHostedShop, isSelfHosted } from "../core/hosted";

// ---- how each kind takes an engine-confirmed USDT payment --------------------------------------

const proofFree = (ctx: Ctx, table: string, id: string, txid: string) =>
  !sq(ctx).query(`SELECT 1 FROM ${table} WHERE lower(trim(payment_proof)) = ? AND id != ? LIMIT 1`).get(txid, id);

registerUsdtConfirmer("order", async (ctx, lead, info) => {
  const db = ctx.db<typeof schema>();
  const o = (await db.select().from(schema.orders).where(eq(schema.orders.id, lead.id)))[0];
  if (!o) return { ok: false, reason: "not_found" };
  if ((o.voided ?? 0) === 1 || (o.status !== "已提交" && o.status !== "待支付")) {
    // 统一规范 rule 2: money after a cancel is never delivered automatically, never dropped silently
    await upsertAnomalyLite(ctx, "paid_after_cancel", o.id, `订单 ${o.id} 取消后收到 USDT`, `USDT ${info.txid}，${fmtUsdt(info.receivedMicro)} USDT。订单状态：${o.status}${o.voided ? "（已作废）" : ""}。请决定补发还是退款。`);
    await sendRiskAlert(ctx, `【AI基地】订单 ${o.id} 取消后收到 USDT`, `${info.txid}，${fmtUsdt(info.receivedMicro)} USDT，订单状态 ${o.status}。请在后台处理（补发或退款）。`, { kind: "paid_after_cancel" });
    await audit(ctx, "system", "order.paid_after_cancel", o.id, { txid: info.txid, usdt: fmtUsdt(info.receivedMicro), status: o.status }, { operatorType: "system" });
    return { ok: false, reason: "paid_after_cancel" };
  }
  if (!o.paymentProof && proofFree(ctx, "orders", o.id, info.txid)) await db.update(schema.orders).set({ paymentProof: info.txid, updatedAt: now() }).where(eq(schema.orders.id, o.id));
  const fresh = (await db.select().from(schema.orders).where(eq(schema.orders.id, o.id)))[0]!;
  const r = await enterPaid(ctx, fresh, info.source);
  return { ok: r.ok, reason: r.ok ? "ok" : r.reason };
});

for (const kind of ["card_application", "card_recharge"] as const) {
  registerUsdtConfirmer(kind, async (ctx, lead, info) => {
    const table = kind === "card_application" ? "card_applications" : "card_recharges";
    const row = sq(ctx).query(`SELECT id, status, payment_proof FROM ${table} WHERE id = ?`).get(lead.id) as { id: string; status: string; payment_proof: string | null } | null;
    if (!row) return { ok: false, reason: "not_found" };
    if (row.status !== "已提交") return { ok: false, reason: `illegal_from_${row.status}` };
    sq(ctx).query(`UPDATE ${table} SET payment_proof = ?, updated_at = ? WHERE id = ?`).run(proofFree(ctx, table, row.id, info.txid) ? info.txid : `${info.txid}#${info.paymentId}`, now(), row.id);
    // the same queue as a confirmed proof (卡台中心 → 手动发卡 / 确认充值到账), never issued blind
    const claimed = await claimPaid(ctx, { kind, id: row.id }, info.source, { status: "已支付", paymentStatus: "已确认", fulfillmentStatus: "待人工", updatedAt: now() });
    return { ok: claimed, reason: claimed ? "ok" : "already_processed" };
  });
}

// GPT 代充: verified on chain, then waits for a person to accept it (adminVerifyProof gpt_topup)
registerUsdtConfirmer("gpt", async (ctx, lead, info) => {
  const row = sq(ctx).query("SELECT id, status FROM gpt_subscriptions WHERE id = ?").get(lead.id) as { id: string; status: string } | null;
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status !== "已提交") return { ok: false, reason: `illegal_from_${row.status}` };
  // the payment stays 待核验 (as created): a person accepts it in 核验工作台
  sq(ctx).query("UPDATE gpt_subscriptions SET payment_proof = ?, usdt_amount = ?, payment_method = CASE WHEN payment_method = '' THEN 'usdt' ELSE payment_method END, updated_at = ? WHERE id = ?")
    .run(proofFree(ctx, "gpt_subscriptions", row.id, info.txid) ? info.txid : `${info.txid}#${info.paymentId}`, fmtUsdt(info.receivedMicro), now(), row.id);
  upsertTodo(ctx, { kind: "gpt_usdt_verified", orderId: row.id, title: `GPT 代充 USDT 已到账，等你验收 ${row.id}`, detail: `${fmtUsdt(info.receivedMicro)} USDT（${info.txid}），链上已核验。到「核验工作台」确认收款后开始代充。`, pinned: true });
  await audit(ctx, "system", "gpt.usdt_engine_verified_pending", row.id, { txid: info.txid, usdt: fmtUsdt(info.receivedMicro), note: "等待人工验收" }, { operatorType: "system" });
  return { ok: true, reason: "verified_manual", manual: true };
});

// 批发商充值 (0262): credited with what arrived, once per txid (creditWholesalerRecharge, shared with the old hash path)
registerUsdtConfirmer(WHOLESALER_RECHARGE, async (ctx, lead, info) => {
  const row = sq(ctx).query("SELECT id, wholesaler_id, status FROM wholesaler_usdt_recharges WHERE id = ?").get(lead.id) as { id: string; wholesaler_id: number; status: string } | null;
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status !== "已提交") return { ok: false, reason: `illegal_from_${row.status}` };
  let credited = 0;
  const r = await confirmPayment(ctx, lead, {
    source: info.source, proof: info.txid, paidUsdtMicro: info.receivedMicro,
    async onItem(c, item) {
      if (item.id !== lead.id) return { ok: true, claimed: false, reason: "other_item" };
      if (sq(c).query("UPDATE wholesaler_usdt_recharges SET status = '已入账', credited_micro = ?, payment_proof = ?, updated_at = ? WHERE id = ? AND status = '已提交'").run(info.receivedMicro, info.txid, now(), row.id).changes !== 1) return { ok: false, claimed: false, reason: "already_processed" };
      const cr = creditWholesalerRecharge(c, row.wholesaler_id, info.receivedMicro, info.txid, "usdt_engine");
      if (!cr.ok) {
        sq(c).query("UPDATE wholesaler_usdt_recharges SET status = '已提交', credited_micro = 0, updated_at = ? WHERE id = ?").run(now(), row.id);
        return { ok: false, claimed: false, reason: cr.reason };
      }
      credited = info.receivedMicro;
      return { ok: true, claimed: true, paidEmitted: true };
    },
  });
  if (r.ok) await audit(ctx, "system", "wholesaler.recharged_usdt_engine", `wholesaler:${row.wholesaler_id}`, { rechargeId: row.id, txid: info.txid, creditedUsdt: fmtUsdt(credited) }, { operatorType: "system" });
  return { ok: r.ok, reason: r.ok ? "credited" : r.reason };
});

async function upsertAnomalyLite(ctx: Ctx, kind: string, orderId: string, title: string, detail: string) {
  upsertTodo(ctx, { kind, orderId, title, detail, pinned: true, escalated: true });
}

// customer emails: black-gold layout (email_layout.ts), the order's language, the agent's brand
const TABLE_OF: Record<string, string> = { order: "orders", card_application: "card_applications", card_recharge: "card_recharges", gpt: "gpt_subscriptions" };
setUsdtMailer(async (ctx, event, lead, vars) => {
  const t = TABLE_OF[lead.kind];
  if (!t) return;
  const row = sq(ctx).query(`SELECT email, lang, agent_id AS agentId FROM ${t} WHERE id = ?`).get(lead.id) as { email: string; lang: string | null; agentId: number | null } | null;
  if (!row?.email) return;
  const brand = await brandFor(ctx, row.agentId);
  const { email: _e, ...rest } = vars;
  await emitEmail(ctx, event, row.email, rest, lead.id, { brand, lang: mailLangOf(row), ...(event === "usdt_underpaid" && lead.kind === "order" ? { buttonUrl: `${brand.site}/#/order/${lead.id}` } : {}) });
});

// ---- shapes -------------------------------------------------------------------------------------

const statusOut = z.object({
  state: z.string(), paymentId: z.string(), chain: z.string(), network: z.string(), address: z.string(), amount: z.string(), tail: z.string(),
  expiresAt: z.number(), graceUntil: z.number(), topup: z.boolean(), confirmations: z.number(), required: z.number(),
  received: z.string(), remaining: z.string(), overpaid: z.string(), overpaidRefund: z.boolean(), delivery: z.string(),
});
const chainOut = z.object({ chain: z.string(), label: z.string(), network: z.string(), recommended: z.boolean(), more: z.boolean(), feeText: z.string(), feeTextEn: z.string(), etaText: z.string(), etaTextEn: z.string(), minConfirmations: z.number() });
const blankStatus: IntentStatus = { state: "none", paymentId: "", chain: "", network: "", address: "", amount: "", tail: "", expiresAt: 0, graceUntil: 0, topup: false, confirmations: 0, required: 0, received: "0.00", remaining: "0.00", overpaid: "0.00", overpaidRefund: false, delivery: "" };

function chainsView(ctx: Ctx, owner: string) {
  return chainsForOwner(ctx, owner).map((c) => ({ chain: c.chain, label: USDT_CHAINS[c.chain].label, network: USDT_CHAINS[c.chain].network, recommended: c.recommended, more: c.more, feeText: c.feeText, feeTextEn: c.feeTextEn, etaText: c.etaText, etaTextEn: c.etaTextEn, minConfirmations: c.minConfirmations }));
}

/** Who may open the USDT payment of a sub-order: the customer, proven like everywhere else for that kind. */
async function customerOwns(ctx: Ctx, kind: SubOrderKind, id: string, email: string, secret: string): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const e = email.trim().toLowerCase();
  if (kind === "order") {
    const o = (await db.select().from(schema.orders).where(eq(schema.orders.id, id)))[0];
    return !!o && o.email.trim().toLowerCase() === e && (await verifyOrderLookup(db, o, secret));
  }
  if (kind === "gpt") {
    const g = (await db.select().from(schema.gptSubscriptions).where(eq(schema.gptSubscriptions.id, id)))[0];
    if (!g || g.email.trim().toLowerCase() !== e) return false;
    if (await verifySecretHash(g.lookupSecretHash, secret)) return true;
    noteWrongSecret();
    return false;
  }
  if (kind === "card_application") {
    // a card application's lookup secret is the ID number the customer typed (as for the card lookup)
    const a = (await db.select().from(schema.cardApplications).where(eq(schema.cardApplications.id, id)))[0];
    if (!a || a.email.trim().toLowerCase() !== e) return false;
    if (await verifySecretHash(a.lookupSecretHash, secret)) return true;
    noteWrongSecret();
    return false;
  }
  if (kind === "card_recharge") {
    // no lookup secret on a recharge: the unguessable recharge number + its email (opening shows only where to pay)
    const r = (await db.select().from(schema.cardRecharges).where(and(eq(schema.cardRecharges.id, id))))[0];
    return !!r && r.email.trim().toLowerCase() === e;
  }
  return false;
}

async function adminCaller(ctx: Ctx, apiKey: string | undefined, scope: string, action: string, target = "", money = false) {
  const auth = await checkScope(ctx, apiKey, scope, action, target);
  if (!auth.ok) return auth;
  if (money) {
    const s = await stepUp(ctx, apiKey);
    if (!s.ok) return { ok: false as const, reason: s.reason };
  }
  return auth;
}
const by = (caller: { operatorId: string; operatorType: string }) => caller.operatorId || caller.operatorType;

function depositOut(ctx: Ctx, d: DepositRow) {
  let hint = "";
  if (d.hint_payment_id) {
    const lead = sq(ctx).query("SELECT ref_id FROM payment_items WHERE payment_id = ? AND role != 'follower' ORDER BY seq LIMIT 1").get(d.hint_payment_id) as { ref_id: string } | null;
    hint = lead?.ref_id ?? d.hint_payment_id;
  }
  return {
    id: d.id, chain: d.chain, network: isChainKey(d.chain) ? USDT_CHAINS[d.chain].label : d.chain, txid: d.txid, explorer: isChainKey(d.chain) ? `${USDT_CHAINS[d.chain].explorerTx}${d.txid}` : "",
    to: d.to_address, from: d.from_address, owner: d.owner, amount: fmtUsdt(d.amount_micro), blockNumber: d.block_number, blockTime: d.block_time * 1000,
    sourceA: d.source_a_ok, sourceB: d.source_b_ok, status: d.status, statusText: DEPOSIT_STATUS[d.status] ?? d.status, matchedKind: d.matched_kind, matchedId: d.matched_id,
    overpaid: fmtUsdt(d.overpaid_micro), refundStatus: d.refund_status, refundTxid: d.refund_txid, note: d.note, hintOrder: hint, createdAt: d.created_at,
  };
}
const depositShape = z.object({
  id: z.number(), chain: z.string(), network: z.string(), txid: z.string(), explorer: z.string(), to: z.string(), from: z.string(), owner: z.string(), amount: z.string(),
  blockNumber: z.number(), blockTime: z.number(), sourceA: z.number(), sourceB: z.number(), status: z.string(), statusText: z.string(), matchedKind: z.string(), matchedId: z.string(),
  overpaid: z.string(), refundStatus: z.string(), refundTxid: z.string(), note: z.string(), hintOrder: z.string(), createdAt: z.number(),
});

const KIND = z.enum(["order", "card_application", "card_recharge", "gpt"]);

// USDT 自动收款免责: a shop owner turns on automatic USDT confirmation + delivery only after accepting this.
// The words change with a new version (the owner accepts again); the acceptance is kept in settings and the audit log.
export const USDT_AUTO_DISCLAIMER = {
  version: "2026-11-04",
  title: "USDT 自动收款免责说明",
  text: [
    "1. USDT 自动收款靠公开的区块链网络和第三方节点自动确认到账，确认后系统自动发货，中间没有人看。",
    "2. 区块链拥堵、分叉或回滚，第三方节点故障或数据出错，有人利用链上转账的漏洞（比如假代币、金额相近的转账）等不可抗力或第三方原因，可能让系统误判到账、自动把库存发出去，造成你的库存或资金损失。",
    "3. Q站 已经做了多重校验（只认官方合约地址、等足确认数、每单金额尾数不同、两个数据源比对、出现异常自动停），但不能保证完全没有风险。",
    "4. 你自愿开启 USDT 自动收款和自动发货，并自行承担由此产生的库存和资金损失；Q站 只提供技术服务，不承担赔偿责任。你可以随时关掉，改回人工核对到账。",
  ].join("\n"),
};
/** Has this shop's owner accepted the current USDT disclaimer? (aiqq.io itself does not need it, nor 单店版: no Q站 service in between,
 *  the licence's no-warranty covers it and the risks are in the docs) */
export function usdtDisclaimerAccepted(ctx: Ctx): boolean {
  return !isHostedShop() || isSelfHosted() || settingValue(ctx, "usdt_auto_disclaimer_version") === USDT_AUTO_DISCLAIMER.version;
}

export const UsdtActions = {
  /** the USDT 自动收款免责说明 and whether the owner has accepted it */
  adminUsdtAutoDisclaimer: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), needed: z.boolean(), version: z.string(), title: z.string(), text: z.string(), accepted: z.boolean(), acceptedAt: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminUsdtAutoDisclaimer");
      const base = { needed: isHostedShop() && !isSelfHosted(), version: USDT_AUTO_DISCLAIMER.version, title: USDT_AUTO_DISCLAIMER.title, text: USDT_AUTO_DISCLAIMER.text };
      if (!auth.ok) return { ok: false, reason: auth.reason, ...base, accepted: false, acceptedAt: 0 };
      return { ok: true, reason: "ok", ...base, accepted: usdtDisclaimerAccepted(ctx), acceptedAt: Number(settingValue(ctx, "usdt_auto_disclaimer_at") || 0) };
    },
  }),
  /** the owner accepts it (only the owner: it is the shop's own risk) */
  adminAcceptUsdtAutoDisclaimer: defineAction({
    request: z.object({ apiKey: z.string().optional(), version: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminAcceptUsdtAutoDisclaimer");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有店主可以同意免责说明" };
      if (args.version !== USDT_AUTO_DISCLAIMER.version) return { ok: false, reason: "stale_version: 免责说明更新了，请刷新后重新阅读" };
      const db = sq(ctx);
      const at = now();
      for (const [k, v] of [["usdt_auto_disclaimer_version", USDT_AUTO_DISCLAIMER.version], ["usdt_auto_disclaimer_at", String(at)]] as const) {
        db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
      }
      await audit(ctx, auth.caller.operatorType, "usdt.auto_disclaimer_accepted", "usdt", { version: USDT_AUTO_DISCLAIMER.version, title: USDT_AUTO_DISCLAIMER.title }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "accepted" };
    },
  }),
  // ---- storefront --------------------------------------------------------------------------------
  usdtChains: defineAction({
    request: z.object({}),
    response: z.object({ enabled: z.boolean(), chains: z.array(chainOut) }),
    async handler(ctx) {
      if (!engineOn(ctx)) return { enabled: false, chains: [] };
      return { enabled: true, chains: chainsView(ctx, "platform") };
    },
  }),

  usdtOpenIntent: defineAction({
    request: z.object({ kind: KIND.default("order"), id: z.string().min(1).max(80), email: z.string().min(3).max(200), secret: z.string().min(1).max(200), chain: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), token: z.string(), status: statusOut, chains: z.array(chainOut) }),
    async handler(ctx, args) {
      const fail = (reason: string) => ({ ok: false, reason, token: "", status: blankStatus, chains: [] });
      if (!engineOn(ctx)) return fail("usdt_engine_off: USDT 自动收款还没打开");
      if (!isChainKey(args.chain)) return fail("chain_off: 请选择网络");
      const kind = args.kind as SubOrderKind;
      if (!(await customerOwns(ctx, kind, args.id, args.email, args.secret))) return fail("order_not_found");
      // 下单和付款同一个网络: the address and amount are shown only on the network the order was made from
      if (kind === "order") {
        const o = (await ctx.db<typeof schema>().select({ ip: schema.orders.ip }).from(schema.orders).where(eq(schema.orders.id, args.id)))[0];
        const ipWrong = payIpRefusal(ctx, o?.ip);
        if (ipWrong) {
          await audit(ctx, "customer", "order.pay_ip_refused", args.id, { via: "usdt", orderNet: ipWrong.orderNet, nowNet: ipWrong.nowNet }, { operatorType: "customer" });
          return fail(ipWrong.reason);
        }
      }
      const r = openIntent(ctx, { kind, id: args.id }, args.chain as ChainKey);
      ctx.invalidateQueries();
      if (!r.ok) return fail(r.reason);
      return { ok: true, reason: "ok", token: r.token, status: r.status, chains: chainsView(ctx, "platform") };
    },
  }),

  usdtIntentStatus: defineAction({
    request: z.object({ token: z.string().min(10).max(120) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), status: statusOut }),
    async handler(ctx, args) {
      const pay = paymentOfToken(ctx, args.token);
      if (!pay) return { ok: false, reason: "not_found", status: blankStatus };
      return { ok: true, reason: "ok", status: intentStatus(ctx, pay.id) };
    },
  }),

  usdtSubmitHint: defineAction({
    request: z.object({ token: z.string().min(10).max(120), txid: z.string().min(1).max(100) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), found: z.number(), status: statusOut }),
    async handler(ctx, args) {
      const pay = paymentOfToken(ctx, args.token);
      if (!pay) return { ok: false, reason: "not_found", found: 0, status: blankStatus };
      const r = await submitHint(ctx, pay.id, args.txid);
      return { ...r, status: intentStatus(ctx, pay.id) };
    },
  }),

  usdtRequestTopup: defineAction({
    request: z.object({ token: z.string().min(10).max(120) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), status: statusOut }),
    async handler(ctx, args) {
      const pay = paymentOfToken(ctx, args.token);
      if (!pay) return { ok: false, reason: "not_found", status: blankStatus };
      const r = requestTopup(ctx, pay.id);
      return r.ok ? { ok: true, reason: "ok", status: r.status } : { ok: false, reason: r.reason, status: intentStatus(ctx, pay.id) };
    },
  }),

  // ---- wholesaler recharge on the engine (0262) ---------------------------------------------------
  // The wholesaler asks for an amount, gets the exact amount (+ tail) and an address of the platform's pool;
  // the engine credits what arrives. Never subject to the ≥ ¥200 rule (a balance top-up, not a payment method).
  wholesalerOpenRecharge: defineAction({
    request: z.object({ wholesalerKey: z.string(), amountUsdt: z.string().min(1).max(30), chain: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), rechargeId: z.string(), token: z.string(), status: statusOut, chains: z.array(chainOut) }),
    async handler(ctx, args) {
      const fail = (reason: string) => ({ ok: false, reason, rechargeId: "", token: "", status: blankStatus, chains: [] });
      const w = await wholesalerByKey(ctx, args.wholesalerKey);
      if (!w || !w.isActive) return fail("invalid_key");
      if (!engineOn(ctx)) return fail("usdt_engine_off: 新的 USDT 充值还没打开，请用 wholesalerGetRechargeInfo + wholesalerSubmitRechargeTx");
      if (!isChainKey(args.chain)) return fail("chain_off: 请选择网络");
      const micro = parseUsdt(args.amountUsdt);
      const min = Math.round((Number(settingValue(ctx, "wholesaler_min_recharge_usdt")) || 100) * 1e6);
      if (!(micro > 0) || micro > 1_000_000 * 1e6) return fail("invalid_amount");
      if (micro < min) return fail("below_min_recharge");
      const db = sq(ctx);
      // the same amount asked again within a day reuses its recharge (and its exact amount while the lock runs)
      let rec = db.query("SELECT id FROM wholesaler_usdt_recharges WHERE wholesaler_id = ? AND status = '已提交' AND usdt_amount = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1").get(w.id, fmtUsdt(micro), now() - 86400_000) as { id: string } | null;
      if (!rec) {
        const open = (db.query("SELECT COUNT(*) AS n FROM wholesaler_usdt_recharges WHERE wholesaler_id = ? AND status = '已提交' AND created_at > ?").get(w.id, now() - 86400_000) as { n: number }).n;
        if (open >= 5) return fail("too_many_open: 未完成的充值太多，请先完成已申请的充值");
        const id = randomId("WRC", 10), pid = randomId("PAY", 12), t = now();
        tx(ctx, () => {
          db.query("INSERT INTO wholesaler_usdt_recharges (id, wholesaler_id, email, usdt_amount, status, site_id, collector, created_at, updated_at) VALUES (?, ?, ?, ?, '已提交', 'main', 'platform', ?, ?)").run(id, w.id, w.contact ?? "", fmtUsdt(micro), t, t);
          db.query(`INSERT INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, status, expires_at, proof, paid_source, paid_at, created_at, updated_at)
            VALUES (?, 'main', 'platform', 'usdt', 'usdt', '', 0, ?, 'pending', NULL, '', '', NULL, ?, ?)`).run(pid, micro, t, t);
          db.query("INSERT INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq) VALUES (?, 'wholesaler_recharge', ?, 'item', 0, 0)").run(pid, id);
        });
        await audit(ctx, "wholesaler", "wholesaler.recharge_opened", `wholesaler:${w.id}`, { rechargeId: id, amountUsdt: fmtUsdt(micro), chain: args.chain }, { operatorType: "wholesaler", operatorId: String(w.id) });
        rec = { id };
      }
      const r = openIntent(ctx, { kind: WHOLESALER_RECHARGE, id: rec.id }, args.chain as ChainKey);
      if (!r.ok) return fail(r.reason);
      return { ok: true, reason: "ok", rechargeId: rec.id, token: r.token, status: r.status, chains: chainsView(ctx, "platform") };
    },
  }),

  wholesalerRechargeStatus: defineAction({
    request: z.object({ wholesalerKey: z.string(), rechargeId: z.string().min(1).max(40) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), rechargeStatus: z.string(), creditedUsdt: z.string(), status: statusOut }),
    async handler(ctx, args) {
      const w = await wholesalerByKey(ctx, args.wholesalerKey);
      if (!w || !w.isActive) return { ok: false, reason: "invalid_key", rechargeStatus: "", creditedUsdt: "0.00", status: blankStatus };
      const row = sq(ctx).query("SELECT r.status, r.credited_micro, i.payment_id FROM wholesaler_usdt_recharges r JOIN payment_items i ON i.ref_kind = 'wholesaler_recharge' AND i.ref_id = r.id WHERE r.id = ? AND r.wholesaler_id = ?").get(args.rechargeId, w.id) as { status: string; credited_micro: number; payment_id: string } | null;
      if (!row) return { ok: false, reason: "not_found", rechargeStatus: "", creditedUsdt: "0.00", status: blankStatus };
      return { ok: true, reason: "ok", rechargeStatus: row.status, creditedUsdt: fmtUsdt(row.credited_micro), status: intentStatus(ctx, row.payment_id) };
    },
  }),

  getAllowedMethods: defineAction({
    request: z.object({ methods: z.array(z.string().max(60)).max(20), amountYuan: z.number().min(0).max(10_000_000), email: z.string().max(200).optional(), deviceCode: z.string().max(200).optional(), requestHost: z.string().optional() }),
    response: z.object({ allowed: z.array(z.string()), usdtOnly: z.boolean(), thresholdYuan: z.number(), message: z.string(), refused: z.record(z.string(), z.string()) }),
    async handler(ctx, args) {
      const d = await allowedMethods(ctx, { methods: args.methods, amountFen: Math.round(args.amountYuan * 100), email: args.email, deviceCode: args.deviceCode, collector: "platform", host: args.requestHost });
      return { allowed: d.allowed, usdtOnly: d.usdtOnly, thresholdYuan: d.thresholdFen / 100, message: d.usdtOnly ? `满 ¥${d.thresholdFen / 100} 的订单只支持 USDT 付款` : "", refused: d.refused };
    },
  }),

  // ---- admin ------------------------------------------------------------------------------------
  adminUsdtOverview: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), engineOn: z.boolean(), shadowOn: z.boolean(),
      chains: z.array(z.object({ chain: z.string(), label: z.string(), network: z.string(), contract: z.string(), decimals: z.number(), enabled: z.boolean(), sort: z.number(), recommended: z.boolean(), more: z.boolean(), feeText: z.string(), feeTextEn: z.string(), etaText: z.string(), etaTextEn: z.string(), minConfirmations: z.number(), finalityTag: z.boolean(), head: z.object({ latest: z.number(), finalized: z.number(), at: z.number() }).nullable() })),
      addresses: z.array(z.object({ id: z.number(), owner: z.string(), chain: z.string(), address: z.string(), status: z.string(), activatedAt: z.number(), retiredAt: z.number(), scanUntil: z.number() })),
      pending: z.array(z.object({ id: z.string(), summary: z.string(), requestedAt: z.number(), effectiveAt: z.number() })),
      settings: z.record(z.string(), z.string()),
      counts: z.object({ unmatched: z.number(), refundPending: z.number(), underpaid: z.number(), held: z.number() }),
      breaker: z.object({ tripped: z.boolean(), reason: z.string(), at: z.number(), recent24h: z.number() }),
      rate: z.object({ okx: z.number(), binance: z.number(), ours: z.number(), reference: z.number(), diffPct: z.number(), at: z.number(), alerted: z.boolean() }).nullable(),
      autoAllowed: z.boolean().default(false),
      shadow: z.object({ total: z.number(), agree: z.number(), rows: z.array(z.object({ depositId: z.number(), chain: z.string(), txid: z.string(), amount: z.string(), would: z.array(z.string()), oldFlow: z.string(), agree: z.boolean(), at: z.number() })) }),
    }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "dashboard:read", "adminUsdtOverview");
      const empty = { engineOn: false, shadowOn: false, chains: [], addresses: [], pending: [], settings: {}, counts: { unmatched: 0, refundPending: 0, underpaid: 0, held: 0 }, breaker: { tripped: false, reason: "", at: 0, recent24h: 0 }, rate: null, shadow: { total: 0, agree: 0, rows: [] } };
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const keys = ["usdt_engine_enabled", "usdt_engine_shadow", "usdt_lock_minutes", "usdt_grace_minutes", "usdt_tail_step", "usdt_tail_max", "usdt_underpay_tolerance", "usdt_overpay_refund_min", "usdt_overpay_accept_pct", "usdt_dual_source_min_cny", "usdt_rate_guard_pct", "usdt_seen_email_enabled", "usdt_only_threshold_enabled", "usdt_only_threshold_cny", "usdt_only_whitelist", "global_usdt_rate", "receiving_change_delay_enabled"];
      const b = engineBreaker(ctx);
      const heads = (c: ChainKey) => chainHead(ctx, c);
      return {
        ok: true, reason: "ok", engineOn: engineOn(ctx), shadowOn: shadowOn(ctx),
        chains: chainRows(ctx).map((c) => ({ chain: c.chain, label: USDT_CHAINS[c.chain].label, network: USDT_CHAINS[c.chain].network, contract: USDT_CHAINS[c.chain].contract, decimals: USDT_CHAINS[c.chain].decimals, enabled: c.enabled, sort: c.sort, recommended: c.recommended, more: c.more, feeText: c.feeText, feeTextEn: c.feeTextEn, etaText: c.etaText, etaTextEn: c.etaTextEn, minConfirmations: c.minConfirmations, finalityTag: !!USDT_CHAINS[c.chain].finalityTag, head: heads(c.chain) })),
        addresses: addressRows(ctx).map((a) => ({ id: a.id, owner: a.owner, chain: a.chain, address: a.address, status: a.status, activatedAt: a.activated_at ?? 0, retiredAt: a.retired_at ?? 0, scanUntil: a.scan_until ?? 0 })),
        pending: pendingAddressChanges(ctx).map((p) => ({ id: p.id, summary: p.summary, requestedAt: p.requested_at, effectiveAt: p.effective_at })),
        settings: Object.fromEntries(keys.map((k) => [k, settingValue(ctx, k)])),
        counts: engineCounts(ctx),
        breaker: { tripped: b.tripped, reason: b.reason, at: b.at, recent24h: b.recent.filter((t) => t > now() - 86400_000).length },
        rate: lastReference(ctx),
        autoAllowed: featureAllowed(ctx, "usdt_auto"),
        shadow: shadowReport(ctx, 50),
      };
    },
  }),

  adminUsdtSaveChain: defineAction({
    request: z.object({ apiKey: z.string().optional(), chain: z.string(), enabled: z.boolean(), sort: z.number().int().min(0).max(99), recommended: z.boolean(), more: z.boolean(), feeText: z.string().max(80), feeTextEn: z.string().max(120), etaText: z.string().max(80), etaTextEn: z.string().max(120), minConfirmations: z.number().int().min(0).max(1000) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminUsdtSaveChain", args.chain);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!isChainKey(args.chain)) return { ok: false, reason: "bad_chain" };
      const before = sq(ctx).query("SELECT * FROM usdt_chains WHERE chain = ?").get(args.chain);
      sq(ctx).query("UPDATE usdt_chains SET enabled = ?, sort = ?, recommended = ?, more = ?, fee_text = ?, fee_text_en = ?, eta_text = ?, eta_text_en = ?, min_confirmations = ?, updated_at = ? WHERE chain = ?")
        .run(args.enabled ? 1 : 0, args.sort, args.recommended ? 1 : 0, args.more ? 1 : 0, args.feeText.trim(), args.feeTextEn.trim(), args.etaText.trim(), args.etaTextEn.trim(), args.minConfirmations, now(), args.chain);
      // one 「推荐」 chip at a time
      if (args.recommended) sq(ctx).query("UPDATE usdt_chains SET recommended = 0 WHERE chain != ?").run(args.chain);
      await audit(ctx, auth.caller.operatorType, "usdt.chain_saved", args.chain, { enabled: args.enabled, sort: args.sort, recommended: args.recommended, more: args.more, minConfirmations: args.minConfirmations }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before, after: sq(ctx).query("SELECT * FROM usdt_chains WHERE chain = ?").get(args.chain) });
      ctx.invalidateQueries();
      return { ok: true, reason: "saved" };
    },
  }),

  adminUsdtRequestAddress: defineAction({
    request: z.object({ apiKey: z.string().optional(), action: z.enum(["add", "replace", "retire"]), chains: z.array(z.string()).min(1).max(5), address: z.string().max(60), replaceAddress: z.string().max(60).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.string(), effectiveAt: z.number() }),
    async handler(ctx, args) {
      // where money goes: the owner only, with a fresh TOTP from a browser session; effective 24 h later
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminUsdtRequestAddress", args.chains.join(","), true);
      if (!auth.ok) return { ok: false, reason: auth.reason, id: "", effectiveAt: 0 };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有所有者可以改收款地址", id: "", effectiveAt: 0 };
      if (!args.chains.every(isChainKey)) return { ok: false, reason: "bad_chain", id: "", effectiveAt: 0 };
      const notify = [settingValue(ctx, "alert_email") || defaultAlertEmail()].filter(Boolean);
      const r = await requestAddressChange(ctx, { owner: "platform", chains: args.chains as ChainKey[], address: args.address, action: args.action, replaceAddress: args.replaceAddress }, { requestedBy: by(auth.caller), totpVerified: true, notify });
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: "requested", id: r.id, effectiveAt: r.effectiveAt } : { ok: false, reason: r.reason, id: "", effectiveAt: 0 };
    },
  }),

  adminUsdtListDeposits: defineAction({
    request: z.object({ apiKey: z.string().optional(), filter: z.enum(["unmatched", "refund", "underpaid", "held", "recent", "shadow"]).default("unmatched"), limit: z.number().int().min(1).max(500).default(100) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), deposits: z.array(depositShape), underpaid: z.array(z.object({ paymentId: z.string(), orderId: z.string(), chain: z.string(), received: z.string(), target: z.string(), remaining: z.string(), updatedAt: z.number() })) }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:read", "adminUsdtListDeposits");
      if (!auth.ok) return { ok: false, reason: auth.reason, deposits: [], underpaid: [] };
      const where: Record<string, string> = {
        unmatched: "status = 'unmatched' AND refund_status != 'pending'",
        refund: "refund_status = 'pending'",
        held: "status = 'held' OR (status = 'reorged' AND payment_id != '')",
        recent: "1 = 1",
        shadow: "status = 'shadow'",
        underpaid: "0 = 1",
      };
      const deps = sq(ctx).query(`SELECT * FROM chain_deposits WHERE ${where[args.filter]} ORDER BY id DESC LIMIT ?`).all(args.limit) as DepositRow[];
      const under = args.filter === "underpaid"
        ? (sq(ctx).query("SELECT id, usdt_chain, usdt_received_micro, usdt_target_micro, updated_at FROM payments WHERE usdt_state = 'underpaid' AND status = 'pending' ORDER BY updated_at DESC LIMIT ?").all(args.limit) as { id: string; usdt_chain: string; usdt_received_micro: number; usdt_target_micro: number; updated_at: number }[])
          .map((p) => {
            const lead = sq(ctx).query("SELECT ref_id FROM payment_items WHERE payment_id = ? AND role != 'follower' ORDER BY seq LIMIT 1").get(p.id) as { ref_id: string } | null;
            return { paymentId: p.id, orderId: lead?.ref_id ?? "", chain: p.usdt_chain, received: fmtUsdt(p.usdt_received_micro), target: fmtUsdt(p.usdt_target_micro), remaining: fmtUsdt(Math.max(0, p.usdt_target_micro - p.usdt_received_micro)), updatedAt: p.updated_at };
          })
        : [];
      return { ok: true, reason: "ok", deposits: deps.map((d) => depositOut(ctx, d)), underpaid: under };
    },
  }),

  adminUsdtMatchDeposit: defineAction({
    request: z.object({ apiKey: z.string().optional(), depositId: z.number().int(), kind: KIND.default("order"), id: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:confirm_paid", "adminUsdtMatchDeposit", `deposit:${args.depositId}`, true);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = await adminMatchDeposit(ctx, args.depositId, { kind: args.kind, id: args.id.trim() } as SubOrderRef, by(auth.caller));
      ctx.invalidateQueries();
      return r;
    },
  }),

  adminUsdtMarkRefunded: defineAction({
    request: z.object({ apiKey: z.string().optional(), depositId: z.number().int(), refundTxid: z.string().max(100) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:refund", "adminUsdtMarkRefunded", `deposit:${args.depositId}`, true);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = await markRefunded(ctx, args.depositId, args.refundTxid, by(auth.caller));
      ctx.invalidateQueries();
      return r;
    },
  }),

  adminUsdtIgnoreDeposit: defineAction({
    request: z.object({ apiKey: z.string().optional(), depositId: z.number().int(), reason: z.string().min(2).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:confirm_paid", "adminUsdtIgnoreDeposit", `deposit:${args.depositId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = ignoreDeposit(ctx, args.depositId, args.reason, by(auth.caller));
      ctx.invalidateQueries();
      return r;
    },
  }),

  adminUsdtReleaseHeld: defineAction({
    request: z.object({ apiKey: z.string().optional(), depositId: z.number().int() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:confirm_paid", "adminUsdtReleaseHeld", `deposit:${args.depositId}`, true);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有所有者可以放行扣住的入账" };
      return releaseHeld(ctx, args.depositId, by(auth.caller));
    },
  }),

  adminUsdtReleaseUnderpaid: defineAction({
    request: z.object({ apiKey: z.string().optional(), paymentId: z.string(), note: z.string().min(2).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:confirm_paid", "adminUsdtReleaseUnderpaid", args.paymentId, true);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = await releaseUnderpaid(ctx, args.paymentId, by(auth.caller), args.note);
      ctx.invalidateQueries();
      return r;
    },
  }),

  adminUsdtResetBreaker: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminUsdtResetBreaker", "", true);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      resetEngineBreaker(ctx, by(auth.caller));
      return { ok: true, reason: "reset" };
    },
  }),

  adminUsdtScanNow: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), report: z.array(z.object({ chain: z.string(), ok: z.boolean(), error: z.string(), seen: z.number(), finalized: z.number(), matched: z.number(), unmatched: z.number() })) }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminUsdtScanNow");
      if (!auth.ok) return { ok: false, reason: auth.reason, report: [] };
      const rep = await engineTick(ctx);
      ctx.invalidateQueries();
      return { ok: true, reason: rep.length ? "scanned" : "engine_off", report: rep.map((r) => ({ chain: r.chain, ok: r.ok, error: r.error ?? "", seen: r.seen, finalized: r.finalized, matched: r.matched, unmatched: r.unmatched })) };
    },
  }),
};
