// 合作后台权限和分级 · 接口 (L2 第二段, docs/plans/合作后台权限-开发清单.md, change log
// docs/refactor/phase5-agent-perm.md).
//
//   withAgentPermissions(all)  server.ts wraps every existing agent action: one agentCan() check,
//                              one line in agent_op_log, an attempt on someone else's order is a
//                              violation (alert + suspend). Master switch off = the action runs as today.
//   agent*                     the agent's new pages and the new permitted actions:
//                                agentMyPermissions / agentOpLog / agentApplyTier / agentSetHandoff
// agentRequestAction
//                                agentResendDeliveryEmail (instead of viewing codes)
//                                agentRevealEmail (certified+, fresh TOTP, 30 / 24 h)
//                                agentDirectResend (partner: ≤¥100, ≤¥300 / 24 h, ≤3, deposit first)
//                                agentListMyRequests
//   agentPermTick              jobs (foundation-ticks): overdue re-send reviews, deposit shortfalls.
//   notifyAgentHandoff         ai_support: forwards a handoff on an agent's site when the agent opted in.
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { checkScope, emitEmail, findAgentBySecret, sendOrderDeliveryMail } from "../actions";
import { isSessionToken, stepUp } from "../auth";
import * as schema from "../schema";
import { defineAction, z, type ActionDef, type Ctx } from "../space-sdk";
import {
  NEVER_PERMS, PERMS, TIER_LABEL, TIER_RANK, TIER_REQUIREMENT, TIERS, agentCan, agentState, effectiveRule, effectiveTier, isTier, logOp, opLog,
  overridesOf, permDef, permOn, recordViolation, resetTierRule, runWithAgentMemo, setHandoffOptIn, setOverride, setSuspended, setTier, setTierRule,
  setDepositShortSince, tierDepositFen, tierRule, tiersOn, usage24h, type AgentLike, type OpRow, type Rule, type Tier,
} from "../core/agent_perm";
import { depositFrozen, depositHistory, depositHold, depositHoldDeduct, depositHoldReturn, depositLocked, depositRecord, depositRefund, depositRequired } from "../core/agent_deposit";
import { emit as emitAlert } from "../core/alerts";
import { auditRow, now, randomId, sq, tx } from "../core/db";
import { deliveryGate } from "../core/delivery_gate";
import { breakerLevel } from "../core/site_gate";
import { decryptVoucherCode } from "../voucher_crypto";
import { moreMenu } from "../core/menu_path";

// ---------------------------------------------------------------------------
// The existing agent actions and the permission each needs
// ---------------------------------------------------------------------------
export const AGENT_ACTION_PERMS: Record<string, string> = {
  agentPortalLogin: "portal.view", agentListSourcedProducts: "portal.view", agentListMyPrices: "portal.view", agentListMyGptPrices: "portal.view",
  agentListChildren: "portal.view", agentGetBranding: "portal.view", agentListMyProducts: "portal.view", agentListMySettlements: "portal.view",
  agentCancelOrder: "order.cancel", agentUpdateProof: "order.proof_edit",
  agentSaveMyPrice: "pricing.edit", agentSaveMyGptPrice: "pricing.edit",
  agentUpdateBranding: "brand.edit", agentUploadLogo: "brand.edit", agentSaveBranding: "brand.edit",
  agentCreateChild: "child.manage", agentSetChildShare: "child.manage",
  agentConfirmSettlement: "settlement.confirm",
  // 合作伙伴自有收款 (modules/self_collect_actions.ts): reads are portal.view, the rest selfcollect.manage
  agentScOverview: "portal.view", agentScLedger: "portal.view", agentScOrders: "portal.view", agentScComplaints: "portal.view", agentScStatement: "portal.view",
  agentScConfirm: "selfcollect.manage", agentScCancel: "selfcollect.manage", agentScUploadQr: "selfcollect.manage", agentScRequestUsdtAddress: "selfcollect.manage",
  agentScSaveGateway: "selfcollect.manage", agentScSelfTest: "selfcollect.manage", agentScReplyComplaint: "selfcollect.manage", agentScTransferCommission: "selfcollect.manage",
  // main since 10-22 (foundation merge): 选品池手动发货 and the child agent's email
  agentListSourcedManualOrders: "portal.view", agentRevealSourcedOrderFields: "sourced.deliver", agentDeliverSourcedOrder: "sourced.deliver",
  agentSetChildEmail: "child.manage",
  // 合作伙伴自有域名 (0207): reading is portal.view, binding / re-checking / removing is brand.edit
  agentListDomains: "portal.view", agentAddDomain: "brand.edit", agentRecheckDomain: "brand.edit", agentRemoveDomain: "brand.edit",
};

type OrderKind = "order" | "card_application" | "card_recharge" | "gpt";
const ORDER_TABLE: Record<OrderKind, string> = { order: "orders", card_application: "card_applications", card_recharge: "card_recharges", gpt: "gpt_subscriptions" };
const KIND_LABEL: Record<OrderKind, string> = { order: "订单", card_application: "开卡申请", card_recharge: "充值单", gpt: "GPT 代充" };
const orderKind = z.enum(["order", "card_application", "card_recharge", "gpt"]).default("order");

type SubOrderRow = { id: string; agent_id: number | null; email: string; status: string; payment_status: string; created_at: number; collector: string; payment_proof?: string | null; risk_score?: number; payable_yuan?: number; due_yuan?: string; amount_cny?: string; spec_id?: number; spec_name?: string; voided?: number };
function subOrder(ctx: Ctx, kind: OrderKind, id: string): SubOrderRow | null {
  return sq(ctx).query(`SELECT * FROM ${ORDER_TABLE[kind]} WHERE id = ?`).get(id) as SubOrderRow | null;
}
const amountFenOf = (r: SubOrderRow): number => Math.round(Number(r.payable_yuan ?? r.amount_cny ?? r.due_yuan ?? 0) * 100);

/**
 * Ownership by agent_id only. Not found → "not_found" (no penalty); someone else's → a violation
 * (alert + suspend) and "not_yours".
 */
async function ownOrder(ctx: Ctx, agent: AgentLike, kind: OrderKind, id: string, action: string, perm: string): Promise<{ ok: true; row: SubOrderRow } | { ok: false; reason: string }> {
  const row = subOrder(ctx, kind, id);
  if (!row) {
    logOp(ctx, { agentId: agent.id, action, perm, target: `${kind}:${id}`, result: "failed", reason: "not_found" });
    return { ok: false, reason: "not_found: 没有这一单" };
  }
  if (row.agent_id !== agent.id) {
    await recordViolation(ctx, agent, action, perm, `${kind}:${id}`, "不是这个合作伙伴的单");
    return { ok: false, reason: "not_yours: 这不是你的单" };
  }
  return { ok: true, row };
}

const maskEmail = (email: string) => {
  if (!email || !email.includes("@")) return "****";
  const [local, domain] = email.split("@");
  return local!.length <= 2 ? `**@${domain}` : `${local!.slice(0, 2)}****@${domain}`;
};
const yuanText = (fen: number) => `¥${(fen / 100).toFixed(2)}`;

/** New sensitive actions: a partner-entry session (password + TOTP) with a TOTP entered in the last minutes. */
async function freshTotp(ctx: Ctx, secretKey: string): Promise<string> {
  if (!isSessionToken(secretKey)) return "session_required: 这个操作要用合作伙伴入口（密码 + 动态验证码）登录后才能做";
  const r = await stepUp(ctx, secretKey);
  return r.ok ? "" : r.reason;
}

async function mailAgent(ctx: Ctx, agentId: number, title: string, summary: string, ref: string): Promise<void> {
  const a = sq(ctx).query("SELECT email FROM agents WHERE id = ?").get(agentId) as { email: string | null } | null;
  if (!a?.email) return;
  try { await emitEmail(ctx, "agent_perm_notice", a.email, { title, summary }, ref); } catch (e) { console.error("[agent_perm] mail failed:", e); }
}

// ---------------------------------------------------------------------------
// The wrapper for the existing agent actions
// ---------------------------------------------------------------------------

/** A refusal that fits an action's own response schema ({ ok:false, reason } + empty values). */
export function refusalFor(def: ActionDef, reason: string): Record<string, unknown> {
  const blank = (t: unknown): unknown => {
    if (t instanceof z.ZodOptional) return undefined;
    if (t instanceof z.ZodNullable) return null;
    if (t instanceof z.ZodDefault) return blank((t as unknown as { unwrap(): unknown }).unwrap());
    if (t instanceof z.ZodArray) return [];
    if (t instanceof z.ZodString) return "";
    if (t instanceof z.ZodNumber) return 0;
    if (t instanceof z.ZodBoolean) return false;
    if (t instanceof z.ZodEnum) return (t.options as unknown[])[0];
    if (t instanceof z.ZodLiteral) return [...(t as unknown as { values: Set<unknown> }).values][0];
    if (t instanceof z.ZodRecord) return {};
    if (t instanceof z.ZodObject) {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(t.shape as Record<string, unknown>)) { const b = blank(v); if (b !== undefined) o[k] = b; }
      return o;
    }
    return undefined;
  };
  const base = def.response instanceof z.ZodObject ? (blank(def.response) as Record<string, unknown>) : {};
  const out = { ...base, ok: false, reason };
  return def.response && !def.response.safeParse(out).success ? { ok: false, reason } : out;
}

function targetOf(args: Record<string, unknown>): string {
  if (typeof args.orderId === "string") return `${typeof args.kind === "string" ? args.kind : "order"}:${args.orderId}`;
  if (typeof args.settlementId === "string") return `settlement:${args.settlementId}`;
  if (typeof args.childId === "number") return `child:${args.childId}`;
  if (typeof args.specId === "number") return `spec:${args.specId}`;
  if (typeof args.planId === "number" || typeof args.planId === "string") return `plan:${args.planId}`;
  return "";
}

async function guarded(ctx: Ctx, name: string, perm: string, def: ActionDef, inner: ActionDef["handler"], args: Record<string, unknown>): Promise<unknown> {
  if (!permOn(ctx)) return inner(ctx, args); // master switch off: exactly today's behaviour
  const key = typeof args?.secretKey === "string" ? args.secretKey : "";
  if (!key) return inner(ctx, args);
  const agent = await findAgentBySecret(ctx.db(), key);
  return runWithAgentMemo(key, agent ?? null, async () => {
    if (!agent) return inner(ctx, args); // the action answers invalid_key itself
    const target = targetOf(args);
    const can = await agentCan(ctx, agent, perm, { action: name, target });
    if (!can.ok) return refusalFor(def, can.reason);
    const res = (await inner(ctx, args)) as { ok?: boolean; reason?: string } | undefined;
    const reason = typeof res?.reason === "string" ? res.reason : "";
    if (res?.ok === false && reason.startsWith("not_yours") && typeof args.orderId === "string") {
      const kind = (typeof args.kind === "string" && args.kind in ORDER_TABLE ? args.kind : "order") as OrderKind;
      const row = subOrder(ctx, kind, args.orderId);
      if (row) await recordViolation(ctx, agent, name, perm, target, "不是这个合作伙伴的单");
      else logOp(ctx, { agentId: agent.id, action: name, perm, target, result: "failed", reason: "not_found" });
    } else {
      logOp(ctx, { agentId: agent.id, action: name, perm, target, result: res?.ok === false ? "failed" : "ok", reason: res?.ok === false ? reason : "" });
    }
    return res;
  });
}

/** server.ts: wrap the existing agent actions with the one permission check. */
export function withAgentPermissions<T extends Record<string, ActionDef>>(all: T): T {
  const out: Record<string, ActionDef> = { ...all };
  for (const [name, perm] of Object.entries(AGENT_ACTION_PERMS)) {
    const def = all[name];
    if (!def) continue;
    const inner = def.handler;
    out[name] = { ...def, handler: (ctx: Ctx, args: Record<string, unknown>) => guarded(ctx, name, perm, def, inner, args) };
  }
  return out as T;
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
const DOCS_DIR = () => join(dirname(process.env.SA_DB_PATH ?? join(import.meta.dir, "../../app.db")), "agent-docs");
const DOC_MIME: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "application/pdf": "pdf" };
type DocMeta = { file: string; name: string; mime: string; bytes: number };
function deleteDocs(ctx: Ctx, appId: string): void {
  const r = sq(ctx).query("SELECT doc_files_json FROM agent_tier_applications WHERE id = ?").get(appId) as { doc_files_json: string } | null;
  let docs: DocMeta[] = [];
  try { docs = JSON.parse(r?.doc_files_json ?? "[]"); } catch { docs = []; }
  for (const d of docs) { try { rmSync(join(DOCS_DIR(), d.file), { force: true }); } catch { /* already gone */ } }
  sq(ctx).query("UPDATE agent_tier_applications SET docs_deleted = 1 WHERE id = ?").run(appId);
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------
const ruleOut = z.object({ enabled: z.boolean(), dailyCap: z.number(), perOrderDailyCap: z.number(), amountCapFen: z.number(), dailyAmountCapFen: z.number(), needsApproval: z.boolean() });
const opOut = z.object({ id: z.number(), agentId: z.number(), action: z.string(), perm: z.string(), permLabel: z.string(), target: z.string(), result: z.string(), reason: z.string(), amountFen: z.number(), ip: z.string(), createdAt: z.number() });
const opRow = (r: OpRow) => ({ id: r.id, agentId: r.agent_id, action: r.action, perm: r.perm, permLabel: permDef(r.perm)?.label ?? NEVER_PERMS[r.perm] ?? r.perm, target: r.target, result: r.result, reason: r.reason, amountFen: r.amount_fen, ip: r.ip, createdAt: r.created_at });
const appOut = z.object({ id: z.string(), agentId: z.number(), agentName: z.string(), toTier: z.string(), status: z.string(), realName: z.string(), idLast4: z.string(), licenseName: z.string(), licenseNo: z.string(), docs: z.array(z.object({ name: z.string(), mime: z.string(), bytes: z.number() })), docsDeleted: z.boolean(), note: z.string(), createdAt: z.number(), reviewedBy: z.string(), reviewedAt: z.number().nullable(), reviewNote: z.string(), depositLockedFen: z.number(), depositNeededFen: z.number(), hints: z.array(z.string()) });
type AppRow = { id: string; agent_id: number; to_tier: string; status: string; real_name: string; id_last4: string; license_name: string; license_no: string; doc_files_json: string; docs_deleted: number; note: string; created_at: number; reviewed_by: string; reviewed_at: number | null; review_note: string };
function eligibilityHints(ctx: Ctx, agentId: number, to: string): string[] {
  const a = sq(ctx).query("SELECT created_at FROM agents WHERE id = ?").get(agentId) as { created_at: number } | null;
  const days = a ? Math.floor((now() - a.created_at) / 86_400_000) : 0;
  const since = now() - 30 * 86_400_000;
  const o = sq(ctx).query("SELECT COUNT(*) AS n, COALESCE(SUM(payable_yuan),0) AS y FROM orders WHERE agent_id = ? AND status IN ('已支付','已交付') AND created_at > ?").get(agentId, since) as { n: number; y: number };
  const hints = [`做合作伙伴 ${days} 天（认证要满 30 天，合作要满 90 天）`, `近 30 天有效单 ${o.n} 单、流水 ¥${Number(o.y).toFixed(2)}${to === "partner" ? "（合作要 ≥100 单或 ≥¥20,000）" : ""}`];
  hints.push("投诉记录：系统里还没有投诉表，请按你掌握的情况判断");
  return hints;
}
function appOf(ctx: Ctx, r: AppRow) {
  let docs: DocMeta[] = [];
  try { docs = JSON.parse(r.doc_files_json); } catch { docs = []; }
  const name = (sq(ctx).query("SELECT name FROM agents WHERE id = ?").get(r.agent_id) as { name: string } | null)?.name ?? "";
  const to = isTier(r.to_tier) ? r.to_tier : "basic";
  return {
    id: r.id, agentId: r.agent_id, agentName: name, toTier: r.to_tier, status: r.status, realName: r.real_name, idLast4: r.id_last4, licenseName: r.license_name, licenseNo: r.license_no,
    docs: docs.map((d) => ({ name: d.name, mime: d.mime, bytes: d.bytes })), docsDeleted: r.docs_deleted === 1, note: r.note, createdAt: r.created_at, reviewedBy: r.reviewed_by,
    reviewedAt: r.reviewed_at, reviewNote: r.review_note, depositLockedFen: depositLocked(ctx, r.agent_id), depositNeededFen: depositRequired(ctx, r.agent_id, to), hints: eligibilityHints(ctx, r.agent_id, r.to_tier),
  };
}
const reqOut = z.object({ id: z.string(), agentId: z.number(), agentName: z.string(), kind: z.string(), orderKind: z.string(), orderId: z.string(), amountFen: z.number(), reason: z.string(), status: z.string(), createdAt: z.number(), decidedBy: z.string(), decidedAt: z.number().nullable(), decisionNote: z.string() });
type ReqRow = { id: string; agent_id: number; kind: string; order_kind: string; order_id: string; amount_fen: number; reason: string; status: string; created_at: number; decided_by: string; decided_at: number | null; decision_note: string };
const reqOf = (ctx: Ctx, r: ReqRow) => ({ id: r.id, agentId: r.agent_id, agentName: (sq(ctx).query("SELECT name FROM agents WHERE id = ?").get(r.agent_id) as { name: string } | null)?.name ?? "", kind: r.kind, orderKind: r.order_kind, orderId: r.order_id, amountFen: r.amount_fen, reason: r.reason, status: r.status, createdAt: r.created_at, decidedBy: r.decided_by, decidedAt: r.decided_at, decisionNote: r.decision_note });
const resendOut = z.object({ id: z.string(), agentId: z.number(), agentName: z.string(), orderId: z.string(), amountFen: z.number(), reason: z.string(), status: z.string(), reviewDueAt: z.number(), createdAt: z.number(), reviewedBy: z.string(), reviewedAt: z.number().nullable(), reviewNote: z.string() });
type ResendRow = { id: string; agent_id: number; order_id: string; amount_fen: number; reason: string; status: string; review_due_at: number; created_at: number; reviewed_by: string; reviewed_at: number | null; review_note: string };
const resendOf = (ctx: Ctx, r: ResendRow) => ({ id: r.id, agentId: r.agent_id, agentName: (sq(ctx).query("SELECT name FROM agents WHERE id = ?").get(r.agent_id) as { name: string } | null)?.name ?? "", orderId: r.order_id, amountFen: r.amount_fen, reason: r.reason, status: r.status, reviewDueAt: r.review_due_at, createdAt: r.created_at, reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at, reviewNote: r.review_note });

const permRowOut = z.object({ key: z.string(), label: z.string(), group: z.string(), allowed: z.boolean(), why: z.string(), rule: ruleOut, used24h: z.number(), usedAmount24hFen: z.number(), note: z.string() });
function permRows(ctx: Ctx, agent: AgentLike) {
  return Promise.all(PERMS.map(async (p) => {
    const can = await agentCan(ctx, agent, p.key, { quiet: true });
    const { rule } = permOn(ctx) ? effectiveRule(ctx, agent.id, p.key) : { rule: p.tiers.basic };
    const use = usage24h(ctx, agent.id, p.key);
    return { key: p.key, label: p.label, group: p.group, allowed: can.ok, why: can.ok ? "" : can.reason.replace(/^[a-z_]+: /, ""), rule, used24h: use.count, usedAmount24hFen: use.amountFen, note: p.note ?? "" };
  }));
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
const key = z.string().min(4);
const noAgent = "invalid_key";

export const AgentPermActions = {
  // ---- agent: what am I allowed to do, my tier, deposit, applications ----
  agentMyPermissions: defineAction({
    request: z.object({ secretKey: key }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), enabled: z.boolean(), tiersEnabled: z.boolean(), tier: z.string(), tierLabel: z.string(), suspended: z.boolean(), suspendReason: z.string(), handoffOptIn: z.boolean(),
      perms: z.array(permRowOut), never: z.array(z.object({ key: z.string(), label: z.string() })),
      deposit: z.object({ lockedFen: z.number(), frozenFen: z.number(), requiredFen: z.number() }),
      tiers: z.array(z.object({ tier: z.string(), label: z.string(), requirement: z.string(), depositFen: z.number(), current: z.boolean() })),
      applications: z.array(appOut),
    }),
    async handler(ctx, args) {
      const empty = { enabled: false, tiersEnabled: false, tier: "basic", tierLabel: TIER_LABEL.basic, suspended: false, suspendReason: "", handoffOptIn: false, perms: [], never: [], deposit: { lockedFen: 0, frozenFen: 0, requiredFen: 0 }, tiers: [], applications: [] };
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent, ...empty };
      const can = await agentCan(ctx, agent, "portal.view", { action: "agentMyPermissions" });
      if (!can.ok) return { ok: false, reason: can.reason, ...empty };
      const st = agentState(ctx, agent.id);
      const tier = effectiveTier(ctx, agent.id);
      const apps = (sq(ctx).query("SELECT * FROM agent_tier_applications WHERE agent_id = ? ORDER BY created_at DESC LIMIT 10").all(agent.id) as AppRow[]).map((r) => ({ ...appOf(ctx, r), hints: [] as string[] }));
      return {
        ok: true, reason: "ok", enabled: permOn(ctx), tiersEnabled: tiersOn(ctx), tier, tierLabel: TIER_LABEL[tier], suspended: permOn(ctx) && st.suspended, suspendReason: st.suspendReason, handoffOptIn: st.handoffOptIn,
        perms: await permRows(ctx, agent), never: Object.entries(NEVER_PERMS).map(([k, label]) => ({ key: k, label })),
        deposit: { lockedFen: depositLocked(ctx, agent.id), frozenFen: depositFrozen(ctx, agent.id), requiredFen: depositRequired(ctx, agent.id) },
        tiers: TIERS.map((t) => ({ tier: t, label: TIER_LABEL[t], requirement: TIER_REQUIREMENT[t], depositFen: tierDepositFen(ctx, t), current: t === tier })),
        applications: apps,
      };
    },
  }),

  agentOpLog: defineAction({
    request: z.object({ secretKey: key, before: z.number().int().optional(), problemsOnly: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), entries: z.array(opOut) }),
    async handler(ctx, args) {
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent, entries: [] };
      const can = await agentCan(ctx, agent, "portal.view", { action: "agentOpLog" });
      if (!can.ok) return { ok: false, reason: can.reason, entries: [] };
      return { ok: true, reason: "ok", entries: opLog(ctx, { agentId: agent.id, before: args.before, result: args.problemsOnly ? "problems" : undefined, limit: 100 }).map(opRow) };
    },
  }),

  agentApplyTier: defineAction({
    request: z.object({
      secretKey: key, toTier: z.enum(["certified", "partner"]), realName: z.string().trim().min(2).max(40), idLast4: z.string().trim().regex(/^[0-9Xx]{4}$/),
      licenseName: z.string().trim().max(100).default(""), licenseNo: z.string().trim().max(40).default(""), note: z.string().trim().max(500).default(""),
      docs: z.array(z.object({ name: z.string().max(80), mime: z.string(), dataBase64: z.string().min(1).max(4_000_000) })).min(1).max(4),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), applicationId: z.string() }),
    async handler(ctx, args) {
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent, applicationId: "" };
      const perm = "portal.view";
      if (!tiersOn(ctx)) return { ok: false, reason: "feature_off: 分级还没开放", applicationId: "" };
      const st = agentState(ctx, agent.id);
      if (st.suspended) return { ok: false, reason: "suspended: 你的合作权限已被暂停，暂时不能申请", applicationId: "" };
      if (TIER_RANK[args.toTier] <= TIER_RANK[st.tier]) return { ok: false, reason: "not_higher: 只能申请比现在高的级别", applicationId: "" };
      if (args.toTier === "partner" && !args.licenseName.trim()) return { ok: false, reason: "license_required: 合作级要填营业执照名称（或写明特批）", applicationId: "" };
      if (sq(ctx).query("SELECT 1 FROM agent_tier_applications WHERE agent_id = ? AND status = 'pending'").get(agent.id)) return { ok: false, reason: "already_pending: 你已经有一个申请在等审核", applicationId: "" };
      const id = randomId("TA", 10);
      const docs: DocMeta[] = [];
      mkdirSync(DOCS_DIR(), { recursive: true });
      for (const d of args.docs) {
        const ext = DOC_MIME[d.mime];
        if (!ext) return { ok: false, reason: "doc_type: 资料只收 png / jpg / webp / pdf", applicationId: "" };
        const buf = Buffer.from(d.dataBase64, "base64");
        if (buf.length === 0 || buf.length > 3_000_000) return { ok: false, reason: "doc_size: 每个文件不能超过 3 MB", applicationId: "" };
        const file = `${id}-${randomBytes(6).toString("hex")}.${ext}`;
        writeFileSync(join(DOCS_DIR(), file), buf);
        docs.push({ file, name: d.name.replace(/[^\p{L}\p{N}._ -]/gu, "").slice(0, 60) || `资料.${ext}`, mime: d.mime, bytes: buf.length });
      }
      sq(ctx).query("INSERT INTO agent_tier_applications (id, agent_id, to_tier, status, real_name, id_last4, license_name, license_no, doc_files_json, note, created_at) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)")
        .run(id, agent.id, args.toTier, args.realName, args.idLast4.toUpperCase(), args.licenseName, args.licenseNo, JSON.stringify(docs), args.note, now());
      logOp(ctx, { agentId: agent.id, action: "agentApplyTier", perm, target: `tier:${args.toTier}`, result: "ok", detail: { applicationId: id, docs: docs.length } });
      await emitAlert(ctx, "agent_tier_application", {
        subject: `【AI基地】合作伙伴升级申请：#${agent.id}「${agent.name}」→ ${TIER_LABEL[args.toTier]}`,
        body: `合作伙伴 #${agent.id}「${agent.name}」申请升到「${TIER_LABEL[args.toTier]}」，交了 ${docs.length} 份资料。到后台「${moreMenu("合作伙伴和批发 › 合作伙伴")}」的「权限和分级 › 待审核」看资料、记保证金、批准或拒绝。`,
        todo: { title: `合作伙伴升级申请 #${agent.id} → ${TIER_LABEL[args.toTier]}`, detail: `申请号 ${id}` },
      });
      return { ok: true, reason: "submitted", applicationId: id };
    },
  }),

  agentSetHandoff: defineAction({
    request: z.object({ secretKey: key, on: z.boolean() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent };
      if (args.on) {
        const can = await agentCan(ctx, agent, "ai.handoff", { action: "agentSetHandoff" });
        if (!can.ok) return { ok: false, reason: can.reason };
      } else if (!permOn(ctx)) return { ok: false, reason: "feature_off: 这个功能还没开放" };
      setHandoffOptIn(ctx, agent.id, args.on);
      logOp(ctx, { agentId: agent.id, action: "agentSetHandoff", perm: "ai.handoff", result: "ok", detail: { on: args.on } });
      return { ok: true, reason: "saved" };
    },
  }),

  // ---- requests: refund / confirm payment / re-send ----
  agentRequestAction: defineAction({
    request: z.object({ secretKey: key, kind: z.enum(["refund", "confirm", "resend"]), orderKind, orderId: z.string().min(1).max(80), reason: z.string().trim().min(2).max(500) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), requestId: z.string() }),
    async handler(ctx, args) {
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent, requestId: "" };
      const perm = args.kind === "refund" ? "order.request_refund" : args.kind === "confirm" ? "order.request_confirm" : "order.request_resend";
      const target = `${args.orderKind}:${args.orderId}`;
      const can = await agentCan(ctx, agent, perm, { action: "agentRequestAction", target });
      if (!can.ok) return { ok: false, reason: can.reason, requestId: "" };
      if (args.kind !== "confirm") {
        const why = await freshTotp(ctx, args.secretKey);
        if (why) return { ok: false, reason: why, requestId: "" };
      }
      const own = await ownOrder(ctx, agent, args.orderKind, args.orderId, "agentRequestAction", perm);
      if (!own.ok) return { ok: false, reason: own.reason, requestId: "" };
      const o = own.row;
      const paid = o.status === "已支付" || o.status === "已交付";
      if (args.kind === "refund" && !paid) return { ok: false, reason: "not_paid: 这一单还没付款，不用退款", requestId: "" };
      if (args.kind === "refund" && o.collector && o.collector !== "platform") return { ok: false, reason: "not_platform: 只有主站收款的单走退款申请", requestId: "" };
      if (args.kind === "confirm" && !(o.status === "已提交" && o.payment_status === "待核验")) return { ok: false, reason: "not_waiting: 只有待核验的单可以申请确认收款", requestId: "" };
      if (args.kind === "confirm" && !String(o.payment_proof ?? "").trim() && !sq(ctx).query("SELECT 1 FROM payment_proofs WHERE order_id = ?").get(o.id)) return { ok: false, reason: "no_proof: 顾客还没交付款凭证", requestId: "" };
      if (args.kind === "resend" && (args.orderKind !== "order" || o.status !== "已交付")) return { ok: false, reason: "not_delivered: 只有已交付的商品订单可以申请补发", requestId: "" };
      if (sq(ctx).query("SELECT 1 FROM agent_requests WHERE agent_id = ? AND kind = ? AND order_kind = ? AND order_id = ? AND status = 'pending'").get(agent.id, args.kind, args.orderKind, args.orderId)) return { ok: false, reason: "already_pending: 这一单已经申请过了，等站长处理", requestId: "" };
      const id = randomId("AR", 10);
      const amountFen = amountFenOf(o);
      sq(ctx).query("INSERT INTO agent_requests (id, agent_id, kind, order_kind, order_id, amount_fen, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)").run(id, agent.id, args.kind, args.orderKind, args.orderId, amountFen, args.reason, now());
      logOp(ctx, { agentId: agent.id, action: "agentRequestAction", perm, target, result: "ok", amountFen, detail: { requestId: id, kind: args.kind } });
      const label = args.kind === "refund" ? "退款" : args.kind === "confirm" ? "确认收款" : "补发";
      await emitAlert(ctx, "agent_perm_request", {
        subject: `【AI基地】合作申请${label}：${KIND_LABEL[args.orderKind]} ${args.orderId}`,
        body: `合作伙伴 #${agent.id}「${agent.name}」申请${label}（${KIND_LABEL[args.orderKind]} ${args.orderId}，${yuanText(amountFen)}）。理由：${args.reason}\n到后台「${moreMenu("合作伙伴和批发 › 合作伙伴")}」的「权限和分级 › 待审核」处理。`,
        todo: { orderId: args.orderKind === "order" ? args.orderId : null, title: `合作申请${label} ${args.orderId}`, detail: `合作伙伴 #${agent.id}：${args.reason}` },
      });
      // a week of refund requests above 10 % of the agent's orders: worth a look
      if (args.kind === "refund") {
        const wk = now() - 7 * 86_400_000;
        const reqs = (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_requests WHERE agent_id = ? AND kind = 'refund' AND created_at > ?").get(agent.id, wk) as { n: number }).n;
        const orders = (sq(ctx).query("SELECT COUNT(*) AS n FROM orders WHERE agent_id = ? AND created_at > ?").get(agent.id, wk) as { n: number }).n;
        if (reqs >= 3 && reqs * 10 > orders) await emitAlert(ctx, "agent_perm_denied", { subject: `【AI基地】合作伙伴退款申请偏多 #${agent.id}`, body: `合作伙伴 #${agent.id}「${agent.name}」最近 7 天申请退款 ${reqs} 次，同期 ${orders} 单（超过 10%）。`, everyMin: 24 * 60 });
      }
      return { ok: true, reason: "requested", requestId: id };
    },
  }),

  agentListMyRequests: defineAction({
    request: z.object({ secretKey: key }),
    response: z.object({ ok: z.boolean(), reason: z.string(), requests: z.array(reqOut), resends: z.array(resendOut) }),
    async handler(ctx, args) {
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent, requests: [], resends: [] };
      const can = await agentCan(ctx, agent, "portal.view", { action: "agentListMyRequests" });
      if (!can.ok) return { ok: false, reason: can.reason, requests: [], resends: [] };
      return {
        ok: true, reason: "ok",
        requests: (sq(ctx).query("SELECT * FROM agent_requests WHERE agent_id = ? ORDER BY created_at DESC LIMIT 100").all(agent.id) as ReqRow[]).map((r) => reqOf(ctx, r)),
        resends: (sq(ctx).query("SELECT * FROM agent_resends WHERE agent_id = ? ORDER BY created_at DESC LIMIT 100").all(agent.id) as ResendRow[]).map((r) => resendOf(ctx, r)),
      };
    },
  }),

  // ---- resend the delivery email to the customer's original address (instead of viewing codes) ----
  agentResendDeliveryEmail: defineAction({
    request: z.object({ secretKey: key, orderId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), emailMasked: z.string() }),
    async handler(ctx, args) {
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent, emailMasked: "" };
      const perm = "order.resend_email";
      const target = `order:${args.orderId}`;
      const can = await agentCan(ctx, agent, perm, { action: "agentResendDeliveryEmail", target });
      if (!can.ok) return { ok: false, reason: can.reason, emailMasked: "" };
      const own = await ownOrder(ctx, agent, "order", args.orderId, "agentResendDeliveryEmail", perm);
      if (!own.ok) return { ok: false, reason: own.reason, emailMasked: "" };
      if (own.row.status !== "已交付") return { ok: false, reason: "not_delivered: 只有已交付的单可以重发交付邮件", emailMasked: "" };
      const order = (await ctx.db<typeof schema>().select().from(schema.orders).where(eq(schema.orders.id, args.orderId)))[0]!;
      const sent = await sendOrderDeliveryMail(ctx, order, true);
      const ok = !!sent && sent.status !== "失败";
      logOp(ctx, { agentId: agent.id, action: "agentResendDeliveryEmail", perm, target, result: ok ? "ok" : "failed", reason: ok ? "" : sent?.status ?? "skipped", detail: { logId: sent?.logId ?? 0 } });
      return { ok, reason: ok ? "resent" : `resend_failed: 没发出去（${sent?.status ?? "邮件场景关着"}）`, emailMasked: maskEmail(order.email) };
    },
  }),

  // ---- certified+: one customer's full email for one order (fresh TOTP, 30 per 24 h, orders of the last 30 days) ----
  agentRevealEmail: defineAction({
    request: z.object({ secretKey: key, orderKind, orderId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), email: z.string(), left24h: z.number() }),
    async handler(ctx, args) {
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent, email: "", left24h: 0 };
      const perm = "customer.email_reveal";
      const target = `${args.orderKind}:${args.orderId}`;
      const can = await agentCan(ctx, agent, perm, { action: "agentRevealEmail", target });
      if (!can.ok) {
        if (can.reason.startsWith("daily_cap")) await emitAlert(ctx, "agent_email_reveal_cap", { subject: `【AI基地】合作伙伴看完整邮箱次数用完 #${agent.id}`, body: `合作伙伴 #${agent.id}「${agent.name}」24 小时内看顾客完整邮箱的次数已用完，又试了一次（${target}）。` });
        return { ok: false, reason: can.reason, email: "", left24h: 0 };
      }
      const why = await freshTotp(ctx, args.secretKey);
      if (why) return { ok: false, reason: why, email: "", left24h: 0 };
      const own = await ownOrder(ctx, agent, args.orderKind, args.orderId, "agentRevealEmail", perm);
      if (!own.ok) return { ok: false, reason: own.reason, email: "", left24h: 0 };
      if (now() - own.row.created_at > 30 * 86_400_000) return { ok: false, reason: "too_old: 只能看 30 天内的单", email: "", left24h: 0 };
      logOp(ctx, { agentId: agent.id, action: "agentRevealEmail", perm, target, result: "ok" });
      auditRow(ctx, "agent", "agent.email_revealed", target, { agentId: agent.id }, { operatorType: "agent", operatorId: String(agent.id) });
      const left = can.rule.dailyCap > 0 ? Math.max(0, can.rule.dailyCap - usage24h(ctx, agent.id, perm).count) : -1;
      return { ok: true, reason: "ok", email: own.row.email, left24h: left };
    },
  }),

  // ---- partner: re-send a small delivery directly (a new code from stock; the cost comes out of the deposit first) ----
  agentDirectResend: defineAction({
    request: z.object({ secretKey: key, orderId: z.string().min(1).max(80), reason: z.string().trim().min(2).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), resendId: z.string(), amountFen: z.number() }),
    async handler(ctx, args) {
      const agent = await findAgentBySecret(ctx.db(), args.secretKey);
      if (!agent) return { ok: false, reason: noAgent, resendId: "", amountFen: 0 };
      const perm = "order.direct_resend";
      const target = `order:${args.orderId}`;
      const pre = subOrder(ctx, "order", args.orderId);
      const amountFen = pre && pre.agent_id === agent.id ? amountFenOf(pre) : 0;
      const can = await agentCan(ctx, agent, perm, { action: "agentDirectResend", target, amountFen });
      if (!can.ok) return { ok: false, reason: can.reason, resendId: "", amountFen };
      const why = await freshTotp(ctx, args.secretKey);
      if (why) return { ok: false, reason: why, resendId: "", amountFen };
      const own = await ownOrder(ctx, agent, "order", args.orderId, "agentDirectResend", perm);
      if (!own.ok) return { ok: false, reason: own.reason, resendId: "", amountFen: 0 };
      const o = own.row;
      const fail = (reason: string) => { logOp(ctx, { agentId: agent.id, action: "agentDirectResend", perm, target, result: "failed", reason, amountFen }); return { ok: false, reason, resendId: "", amountFen }; };
      if (o.status !== "已交付") return fail("not_delivered: 只有已交付的单可以补发");
      if ((o.risk_score ?? 0) >= 30) return fail("risk_high: 风险分 30 以上的单不能直接补发，请申请让站长处理");
      if ((o.voided ?? 0) === 1) return fail("voided: 这一单已作废");
      if (sq(ctx).query("SELECT 1 FROM refund_records WHERE order_id = ?").get(o.id)) return fail("refunded: 这一单有退款记录，不能补发");
      const spec = sq(ctx).query("SELECT id, inventory_mode FROM specs WHERE id = ?").get(o.spec_id ?? 0) as { id: number; inventory_mode: string } | null;
      if (!spec || spec.inventory_mode !== "pool") return fail("not_code: 只有卡密类商品可以直接补发");
      if (!(amountFen > 0)) return fail("amount_invalid: 这一单金额是 0，不能补发");
      if (breakerLevel() >= 2) return fail("circuit_open: 系统临时维护，暂停发货");
      // the one delivery gate (breaker, local breakers, holds): a delivered order is final, so "payment_not_final" with 已交付 passes
      const gate = await deliveryGate(ctx, { kind: "order", id: o.id }, { source: "agent_direct_resend", takeStock: false });
      if (!gate.ok && !(gate.reason === "payment_not_final" && gate.detail.startsWith("已交付"))) return fail(`gate_${gate.reason}: 这一单现在不能发货（${gate.detail}）`);
      const poolIds = (sq(ctx).query("SELECT id FROM voucher_pools WHERE spec_id = ?").all(spec.id) as { id: number }[]).map((p) => p.id);
      const cands = (sq(ctx).query("SELECT id, code, code_type, spec_id, pool_id FROM voucher_codes WHERE status = 'available' ORDER BY id").all() as { id: number; code: string; code_type: string; spec_id: number | null; pool_id: number | null }[])
        .filter((c) => c.spec_id === spec.id || (c.pool_id != null && poolIds.includes(c.pool_id)));
      if (cands.length === 0) return fail("out_of_stock: 库存不够，不能补发");
      const id = randomId("RS", 10);
      let plain = "";
      let picked: (typeof cands)[number] | null = null;
      for (const c of cands.slice(0, 5)) { const p = await decryptVoucherCode(c.code); if (p) { plain = p; picked = c; break; } }
      if (!picked) return fail("decrypt_failed: 卡密读不出来，请联系站长");
      const oldCode = sq(ctx).query("SELECT id FROM voucher_codes WHERE order_id = ? AND status = 'used' ORDER BY id LIMIT 1").get(o.id) as { id: number } | null;
      const result = (() => {
        try {
          return tx(ctx, () => {
            const hold = depositHold(ctx, agent.id, amountFen, { ref: id, note: `直接补发 ${o.id}（待站长复核）`, by: `agent:${agent.id}` });
            if (!hold.ok) throw new Error("deposit");
            if (sq(ctx).query("UPDATE voucher_codes SET status = 'used', order_id = ?, used_at = ? WHERE id = ? AND status = 'available'").run(o.id, now(), picked!.id).changes !== 1) throw new Error("race");
            if (oldCode) sq(ctx).query("UPDATE voucher_codes SET status = 'replaced' WHERE id = ?").run(oldCode.id);
            sq(ctx).query("UPDATE orders SET delivery_credential = ?, delivery_credential_type = ?, updated_at = ? WHERE id = ?").run(plain, picked!.code_type || "code", now(), o.id);
            sq(ctx).query("INSERT INTO inventory_ledger (spec_id, order_id, kind, delta, before_qty, after_qty, credential_ref, note, created_at) VALUES (?, ?, 'resend', -1, NULL, NULL, ?, ?, ?)").run(spec.id, o.id, `code#${picked!.id}`, `合作伙伴 #${agent.id} 直接补发 ${id}`, now());
            sq(ctx).query("INSERT INTO agent_resends (id, agent_id, order_id, amount_fen, old_code_id, new_code_id, reason, status, review_due_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?)")
              .run(id, agent.id, o.id, amountFen, oldCode?.id ?? null, picked!.id, args.reason, now() + 7 * 86_400_000, now());
            return "ok";
          });
        } catch (e) {
          if (e instanceof Error && (e.message === "deposit" || e.message === "race")) return e.message;
          throw e;
        }
      })();
      if (result === "deposit") return fail(`deposit_insufficient: 保证金不够（需要 ${yuanText(amountFen)}，现有 ${yuanText(depositLocked(ctx, agent.id))}）`);
      if (result === "race") return fail("out_of_stock: 刚好被别的单用掉了，请再试一次");
      logOp(ctx, { agentId: agent.id, action: "agentDirectResend", perm, target, result: "ok", amountFen, detail: { resendId: id } });
      const fresh = (await ctx.db<typeof schema>().select().from(schema.orders).where(eq(schema.orders.id, o.id)))[0]!;
      await sendOrderDeliveryMail(ctx, fresh, true);
      await emitAlert(ctx, "agent_direct_resend", {
        subject: `【AI基地】合作级合作伙伴直接补发 ${o.id}（${yuanText(amountFen)}）`,
        body: `合作伙伴 #${agent.id}「${agent.name}」给 ${o.id} 直接补发了一个新卡密，${yuanText(amountFen)} 已从保证金里先扣出（冻结）。理由：${args.reason}\n请 7 天内到后台「${moreMenu("合作伙伴和批发 › 合作伙伴")}」的「权限和分级 › 补发复核」决定退回或扣除。`,
        todo: { orderId: o.id, title: `合作伙伴补发待复核 ${o.id}`, detail: `补发号 ${id}，${yuanText(amountFen)}，7 天内复核` },
      });
      return { ok: true, reason: "resent", resendId: id, amountFen };
    },
  }),

  adminAgentPermOverview: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), enabled: z.boolean(), tiersEnabled: z.boolean(), suspendOnViolation: z.boolean(),
      tiers: z.array(z.object({ tier: z.string(), label: z.string(), requirement: z.string(), depositFen: z.number() })),
      perms: z.array(z.object({ key: z.string(), label: z.string(), group: z.string(), legacy: z.boolean(), fixed: z.boolean(), note: z.string(), rules: z.record(z.string(), ruleOut.extend({ custom: z.boolean() })) })),
      never: z.array(z.object({ key: z.string(), label: z.string() })),
      agents: z.array(z.object({ id: z.number(), name: z.string(), refCode: z.string(), status: z.string(), tier: z.string(), suspended: z.boolean(), suspendReason: z.string(), depositLockedFen: z.number(), depositFrozenFen: z.number(), depositRequiredFen: z.number(), depositShortSince: z.number().nullable(), overrides: z.number(), ops24h: z.number(), problems24h: z.number() })),
      pending: z.object({ applications: z.number(), requests: z.number(), resends: z.number() }),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminAgentPermOverview");
      const empty = { enabled: false, tiersEnabled: false, suspendOnViolation: true, tiers: [], perms: [], never: [], agents: [], pending: { applications: 0, requests: 0, resends: 0 } };
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const db = sq(ctx);
      const since = now() - 86_400_000;
      const agents = (db.query("SELECT id, name, ref_code, status FROM agents ORDER BY id").all() as { id: number; name: string; ref_code: string; status: string }[]).map((a) => {
        const st = agentState(ctx, a.id);
        const c = db.query("SELECT COUNT(*) AS n, SUM(CASE WHEN result IN ('denied','violation') THEN 1 ELSE 0 END) AS p FROM agent_op_log WHERE agent_id = ? AND created_at > ?").get(a.id, since) as { n: number; p: number | null };
        return { id: a.id, name: a.name, refCode: a.ref_code, status: a.status, tier: st.tier, suspended: st.suspended, suspendReason: st.suspendReason, depositLockedFen: depositLocked(ctx, a.id), depositFrozenFen: depositFrozen(ctx, a.id), depositRequiredFen: depositRequired(ctx, a.id, st.tier), depositShortSince: st.depositShortSince, overrides: overridesOf(ctx, a.id).length, ops24h: Number(c.n), problems24h: Number(c.p ?? 0) };
      });
      const count = (sql: string) => (db.query(sql).get() as { n: number }).n;
      return {
        ok: true, reason: "ok", enabled: permOn(ctx), tiersEnabled: tiersOn(ctx), suspendOnViolation: (db.query("SELECT value FROM settings WHERE key = 'agent_perm_suspend_on_violation'").get() as { value: string } | null)?.value !== "0",
        tiers: TIERS.map((t) => ({ tier: t, label: TIER_LABEL[t], requirement: TIER_REQUIREMENT[t], depositFen: tierDepositFen(ctx, t) })),
        perms: PERMS.map((p) => ({
          key: p.key, label: p.label, group: p.group, legacy: p.legacy, fixed: !!p.fixed, note: p.note ?? "",
          rules: Object.fromEntries(TIERS.map((t) => [t, { ...tierRule(ctx, t, p.key), custom: !!db.query("SELECT 1 FROM agent_tier_permissions WHERE tier = ? AND perm = ?").get(t, p.key) }])),
        })),
        never: Object.entries(NEVER_PERMS).map(([k, label]) => ({ key: k, label })),
        agents,
        pending: { applications: count("SELECT COUNT(*) AS n FROM agent_tier_applications WHERE status = 'pending'"), requests: count("SELECT COUNT(*) AS n FROM agent_requests WHERE status = 'pending'"), resends: count("SELECT COUNT(*) AS n FROM agent_resends WHERE status = 'pending_review'") },
      };
    },
  }),

  adminAgentPermDetail: defineAction({
    request: z.object({ apiKey: z.string(), agentId: z.number().int() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), tier: z.string(), effectiveTier: z.string(), suspended: z.boolean(), suspendReason: z.string(), suspendedAt: z.number().nullable(), handoffOptIn: z.boolean(),
      overrides: z.array(z.object({ perm: z.string(), enabled: z.boolean(), note: z.string() })), perms: z.array(permRowOut),
      deposit: z.object({ lockedFen: z.number(), frozenFen: z.number(), requiredFen: z.number(), history: z.array(z.object({ id: z.number(), bucket: z.string(), fen: z.number(), kind: z.string(), ref: z.string(), note: z.string(), by: z.string(), at: z.number() })) }),
      log: z.array(opOut),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminAgentPermDetail", `agent:${args.agentId}`);
      const empty = { tier: "basic", effectiveTier: "basic", suspended: false, suspendReason: "", suspendedAt: null, handoffOptIn: false, overrides: [], perms: [], deposit: { lockedFen: 0, frozenFen: 0, requiredFen: 0, history: [] }, log: [] };
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const a = sq(ctx).query("SELECT id, name, ref_code AS refCode, status FROM agents WHERE id = ?").get(args.agentId) as AgentLike | null;
      if (!a) return { ok: false, reason: "agent_not_found", ...empty };
      const st = agentState(ctx, a.id);
      return {
        ok: true, reason: "ok", tier: st.tier, effectiveTier: effectiveTier(ctx, a.id), suspended: st.suspended, suspendReason: st.suspendReason, suspendedAt: st.suspendedAt, handoffOptIn: st.handoffOptIn,
        overrides: overridesOf(ctx, a.id), perms: await permRows(ctx, a),
        deposit: { lockedFen: depositLocked(ctx, a.id), frozenFen: depositFrozen(ctx, a.id), requiredFen: depositRequired(ctx, a.id, st.tier), history: depositHistory(ctx, a.id).map((h) => ({ id: h.id, bucket: h.bucket, fen: h.cny_fen, kind: h.kind, ref: h.ref, note: h.note, by: h.created_by, at: h.created_at })) },
        log: opLog(ctx, { agentId: a.id, limit: 100 }).map(opRow),
      };
    },
  }),

  adminSetAgentTierRule: defineAction({
    request: z.object({ apiKey: z.string(), tier: z.enum(TIERS), perm: z.string(), reset: z.boolean().default(false), rule: ruleOut.optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSetAgentTierRule", `${args.tier}:${args.perm}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const by = auth.caller.operatorId || auth.caller.operatorType;
      if (args.reset) { resetTierRule(ctx, args.tier, args.perm, by); return { ok: true, reason: "reset" }; }
      if (!args.rule) return { ok: false, reason: "rule_required" };
      return setTierRule(ctx, args.tier, args.perm, args.rule as Rule, by);
    },
  }),

  adminSetAgentPermOverride: defineAction({
    request: z.object({ apiKey: z.string(), agentId: z.number().int(), perm: z.string(), enabled: z.boolean().nullable(), note: z.string().max(200).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSetAgentPermOverride", `agent:${args.agentId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!sq(ctx).query("SELECT 1 FROM agents WHERE id = ?").get(args.agentId)) return { ok: false, reason: "agent_not_found" };
      return setOverride(ctx, args.agentId, args.perm, args.enabled, auth.caller.operatorId || auth.caller.operatorType, args.note);
    },
  }),

  adminSetAgentTier: defineAction({
    request: z.object({ apiKey: z.string(), agentId: z.number().int(), tier: z.enum(TIERS), reason: z.string().trim().min(1).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSetAgentTier", `agent:${args.agentId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!sq(ctx).query("SELECT 1 FROM agents WHERE id = ?").get(args.agentId)) return { ok: false, reason: "agent_not_found" };
      const need = depositRequired(ctx, args.agentId, args.tier);
      const have = depositLocked(ctx, args.agentId);
      if (TIER_RANK[args.tier] > TIER_RANK[agentState(ctx, args.agentId).tier] && have < need) return { ok: false, reason: `deposit_short: 保证金不够（要 ${yuanText(need)}，现有 ${yuanText(have)}），先记保证金到账` };
      setTier(ctx, args.agentId, args.tier, auth.caller.operatorId || "owner", args.reason);
      await mailAgent(ctx, args.agentId, `你的合作伙伴级别改为「${TIER_LABEL[args.tier]}」`, `你的合作伙伴级别已改为「${TIER_LABEL[args.tier]}」。原因：${args.reason}`, `agent:${args.agentId}`);
      return { ok: true, reason: "saved" };
    },
  }),

  adminSetAgentSuspended: defineAction({
    request: z.object({ apiKey: z.string(), agentId: z.number().int(), suspended: z.boolean(), reason: z.string().trim().min(1).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSetAgentSuspended", `agent:${args.agentId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!sq(ctx).query("SELECT 1 FROM agents WHERE id = ?").get(args.agentId)) return { ok: false, reason: "agent_not_found" };
      setSuspended(ctx, args.agentId, args.suspended, auth.caller.operatorId || "owner", args.reason);
      return { ok: true, reason: args.suspended ? "suspended" : "restored" };
    },
  }),

  adminListAgentTierApplications: defineAction({
    request: z.object({ apiKey: z.string(), status: z.enum(["pending", "approved", "rejected", "all"]).default("pending") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), applications: z.array(appOut) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminListAgentTierApplications");
      if (!auth.ok) return { ok: false, reason: auth.reason, applications: [] };
      const rows = (args.status === "all" ? sq(ctx).query("SELECT * FROM agent_tier_applications ORDER BY created_at DESC LIMIT 200").all() : sq(ctx).query("SELECT * FROM agent_tier_applications WHERE status = ? ORDER BY created_at DESC LIMIT 200").all(args.status)) as AppRow[];
      return { ok: true, reason: "ok", applications: rows.map((r) => appOf(ctx, r)) };
    },
  }),

  adminGetAgentTierDoc: defineAction({
    request: z.object({ apiKey: z.string(), applicationId: z.string(), index: z.number().int().min(0).max(9) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), name: z.string(), mime: z.string(), dataUrl: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminGetAgentTierDoc", args.applicationId);
      if (!auth.ok) return { ok: false, reason: auth.reason, name: "", mime: "", dataUrl: "" };
      const r = sq(ctx).query("SELECT * FROM agent_tier_applications WHERE id = ?").get(args.applicationId) as AppRow | null;
      if (!r) return { ok: false, reason: "not_found", name: "", mime: "", dataUrl: "" };
      if (r.docs_deleted === 1) return { ok: false, reason: "docs_deleted: 审核结束后资料已删除，只留了核对结果", name: "", mime: "", dataUrl: "" };
      const d = (JSON.parse(r.doc_files_json) as DocMeta[])[args.index];
      const p = d ? join(DOCS_DIR(), d.file) : "";
      if (!d || !existsSync(p)) return { ok: false, reason: "not_found", name: "", mime: "", dataUrl: "" };
      auditRow(ctx, auth.caller.operatorId || "owner", "agent_tier.doc_viewed", args.applicationId, { index: args.index }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", name: d.name, mime: d.mime, dataUrl: `data:${d.mime};base64,${readFileSync(p).toString("base64")}` };
    },
  }),

  adminDecideAgentTierApplication: defineAction({
    request: z.object({ apiKey: z.string(), applicationId: z.string(), approve: z.boolean(), note: z.string().trim().min(1).max(500) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminDecideAgentTierApplication", args.applicationId);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = sq(ctx).query("SELECT * FROM agent_tier_applications WHERE id = ?").get(args.applicationId) as AppRow | null;
      if (!r) return { ok: false, reason: "not_found" };
      if (r.status !== "pending") return { ok: false, reason: `not_pending: 这个申请已经${r.status === "approved" ? "批准" : "处理"}过了` };
      const to = isTier(r.to_tier) ? r.to_tier : "basic";
      const by = auth.caller.operatorId || "owner";
      if (args.approve) {
        const need = depositRequired(ctx, r.agent_id, to);
        const have = depositLocked(ctx, r.agent_id);
        if (have < need) return { ok: false, reason: `deposit_short: 保证金不够（要 ${yuanText(need)}，现有 ${yuanText(have)}），先在下面记保证金到账` };
      }
      if (sq(ctx).query("UPDATE agent_tier_applications SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND status = 'pending'").run(args.approve ? "approved" : "rejected", by, now(), args.note, r.id).changes !== 1) return { ok: false, reason: "not_pending" };
      if (args.approve) setTier(ctx, r.agent_id, to, by, `升级申请 ${r.id}：${args.note}`);
      deleteDocs(ctx, r.id); // the originals do not stay on the server; the check result and ID last-4 remain
      auditRow(ctx, by, args.approve ? "agent_tier.approved" : "agent_tier.rejected", r.id, { agentId: r.agent_id, toTier: to, note: args.note }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      await mailAgent(ctx, r.agent_id, args.approve ? `升级到「${TIER_LABEL[to]}」已通过` : `升级到「${TIER_LABEL[to]}」没有通过`, args.approve ? `你的合作伙伴级别已升为「${TIER_LABEL[to]}」，新权限在合作后台「权限和级别」里能看到。${args.note}` : `你的升级申请没有通过。原因：${args.note}`, r.id);
      return { ok: true, reason: args.approve ? "approved" : "rejected" };
    },
  }),

  adminListAgentRequests: defineAction({
    request: z.object({ apiKey: z.string(), status: z.enum(["pending", "done", "rejected", "all"]).default("pending") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), requests: z.array(reqOut) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:read", "adminListAgentRequests");
      if (!auth.ok) return { ok: false, reason: auth.reason, requests: [] };
      const rows = (args.status === "all" ? sq(ctx).query("SELECT * FROM agent_requests ORDER BY created_at DESC LIMIT 300").all() : sq(ctx).query("SELECT * FROM agent_requests WHERE status = ? ORDER BY created_at DESC LIMIT 300").all(args.status)) as ReqRow[];
      return { ok: true, reason: "ok", requests: rows.map((r) => reqOf(ctx, r)) };
    },
  }),

  adminDecideAgentRequest: defineAction({
    request: z.object({ apiKey: z.string(), id: z.string(), done: z.boolean(), note: z.string().trim().min(1).max(500) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:read", "adminDecideAgentRequest", args.id);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = sq(ctx).query("SELECT * FROM agent_requests WHERE id = ?").get(args.id) as ReqRow | null;
      if (!r) return { ok: false, reason: "not_found" };
      const by = auth.caller.operatorId || "owner";
      if (sq(ctx).query("UPDATE agent_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'").run(args.done ? "done" : "rejected", by, now(), args.note, r.id).changes !== 1) return { ok: false, reason: "not_pending: 已经处理过了" };
      auditRow(ctx, by, "agent_request.decided", r.id, { done: args.done, note: args.note, kind: r.kind, order: `${r.order_kind}:${r.order_id}` }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      const label = r.kind === "refund" ? "退款" : r.kind === "confirm" ? "确认收款" : "补发";
      await mailAgent(ctx, r.agent_id, `${label}申请${args.done ? "已处理" : "没有通过"}：${r.order_id}`, `你对 ${r.order_id} 的${label}申请${args.done ? "已处理" : "没有通过"}。说明：${args.note}`, r.id);
      return { ok: true, reason: args.done ? "done" : "rejected" };
    },
  }),

  adminListAgentResends: defineAction({
    request: z.object({ apiKey: z.string(), status: z.enum(["pending_review", "returned", "deducted", "all"]).default("pending_review") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), resends: z.array(resendOut) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:read", "adminListAgentResends");
      if (!auth.ok) return { ok: false, reason: auth.reason, resends: [] };
      const rows = (args.status === "all" ? sq(ctx).query("SELECT * FROM agent_resends ORDER BY created_at DESC LIMIT 300").all() : sq(ctx).query("SELECT * FROM agent_resends WHERE status = ? ORDER BY created_at DESC LIMIT 300").all(args.status)) as ResendRow[];
      return { ok: true, reason: "ok", resends: rows.map((r) => resendOf(ctx, r)) };
    },
  }),

  adminReviewAgentResend: defineAction({
    request: z.object({ apiKey: z.string(), id: z.string(), outcome: z.enum(["return", "deduct"]), note: z.string().trim().min(1).max(500) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminReviewAgentResend", args.id);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = sq(ctx).query("SELECT * FROM agent_resends WHERE id = ?").get(args.id) as ResendRow | null;
      if (!r) return { ok: false, reason: "not_found" };
      const by = auth.caller.operatorId || "owner";
      const res = (() => {
        try {
          return tx(ctx, () => {
            if (sq(ctx).query("UPDATE agent_resends SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND status = 'pending_review'").run(args.outcome === "return" ? "returned" : "deducted", by, now(), args.note, r.id).changes !== 1) return "not_pending";
            const opts = { ref: r.id, note: `补发复核：${args.outcome === "return" ? "退回保证金" : "扣除"}（${args.note}）`.slice(0, 300), by };
            const m = args.outcome === "return" ? depositHoldReturn(ctx, r.agent_id, r.amount_fen, opts) : depositHoldDeduct(ctx, r.agent_id, r.amount_fen, opts);
            if (!m.ok) throw new Error("money");
            return "ok";
          });
        } catch (e) {
          if (e instanceof Error && e.message === "money") return "money";
          throw e;
        }
      })();
      if (res === "not_pending") return { ok: false, reason: "not_pending: 已经复核过了" };
      if (res === "money") return { ok: false, reason: "frozen_insufficient: 冻结的钱对不上，请看保证金流水" };
      auditRow(ctx, by, "agent_resend.reviewed", r.id, { outcome: args.outcome, note: args.note, amountFen: r.amount_fen }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      await mailAgent(ctx, r.agent_id, `补发复核：${r.order_id}`, args.outcome === "return" ? `你给 ${r.order_id} 的补发（${yuanText(r.amount_fen)}）不扣你的钱，已退回保证金。${args.note}` : `你给 ${r.order_id} 的补发（${yuanText(r.amount_fen)}）由你承担，已从保证金扣除。${args.note}`, r.id);
      return { ok: true, reason: args.outcome === "return" ? "returned" : "deducted" };
    },
  }),

  adminRecordAgentDeposit: defineAction({
    request: z.object({ apiKey: z.string(), agentId: z.number().int(), amountYuan: z.number().positive().max(1_000_000), ref: z.string().trim().min(1).max(120), note: z.string().trim().max(300).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), lockedFen: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminRecordAgentDeposit", `agent:${args.agentId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, lockedFen: 0 };
      const su = await stepUp(ctx, args.apiKey);
      if (!su.ok) return { ok: false, reason: su.reason, lockedFen: 0 };
      if (!sq(ctx).query("SELECT 1 FROM agents WHERE id = ?").get(args.agentId)) return { ok: false, reason: "agent_not_found", lockedFen: 0 };
      if (sq(ctx).query("SELECT 1 FROM balance_ledger WHERE account_kind = 'agent_deposit' AND account_id = ? AND kind = 'credit' AND ref = ?").get(String(args.agentId), args.ref)) return { ok: false, reason: "duplicate_ref: 这个转账凭证已经记过了", lockedFen: depositLocked(ctx, args.agentId) };
      const r = depositRecord(ctx, args.agentId, Math.round(args.amountYuan * 100), { ref: args.ref, note: args.note || "保证金到账（USDT / 对公）", by: auth.caller.operatorId || "owner" });
      if (!r.ok) return { ok: false, reason: r.reason, lockedFen: depositLocked(ctx, args.agentId) };
      if (depositLocked(ctx, args.agentId) >= depositRequired(ctx, args.agentId)) setDepositShortSince(ctx, args.agentId, null);
      await mailAgent(ctx, args.agentId, "保证金已到账", `收到你的保证金 ¥${args.amountYuan.toFixed(2)}（凭证 ${args.ref}），现在保证金共 ${yuanText(depositLocked(ctx, args.agentId))}。`, `agent:${args.agentId}`);
      return { ok: true, reason: "recorded", lockedFen: depositLocked(ctx, args.agentId) };
    },
  }),

  adminRefundAgentDeposit: defineAction({
    request: z.object({ apiKey: z.string(), agentId: z.number().int(), amountYuan: z.number().positive().max(1_000_000), note: z.string().trim().min(1).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), lockedFen: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminRefundAgentDeposit", `agent:${args.agentId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, lockedFen: 0 };
      const su = await stepUp(ctx, args.apiKey);
      if (!su.ok) return { ok: false, reason: su.reason, lockedFen: 0 };
      const fen = Math.round(args.amountYuan * 100);
      if (depositFrozen(ctx, args.agentId) > 0) return { ok: false, reason: "resend_pending: 还有补发没复核完（冻结中），先复核再退保证金", lockedFen: depositLocked(ctx, args.agentId) };
      const r = depositRefund(ctx, args.agentId, fen, { ref: `refund:${now()}`, note: args.note, by: auth.caller.operatorId || "owner" });
      return { ok: r.ok, reason: r.ok ? "refunded" : r.reason, lockedFen: depositLocked(ctx, args.agentId) };
    },
  }),

  adminAgentOpLog: defineAction({
    request: z.object({ apiKey: z.string(), agentId: z.number().int().optional(), problemsOnly: z.boolean().default(false), before: z.number().int().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), entries: z.array(opOut.extend({ agentName: z.string() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminAgentOpLog");
      if (!auth.ok) return { ok: false, reason: auth.reason, entries: [] };
      const names = new Map((sq(ctx).query("SELECT id, name FROM agents").all() as { id: number; name: string }[]).map((a) => [a.id, a.name] as const));
      return { ok: true, reason: "ok", entries: opLog(ctx, { agentId: args.agentId, result: args.problemsOnly ? "problems" : undefined, before: args.before, limit: 200 }).map((r) => ({ ...opRow(r), agentName: names.get(r.agent_id) ?? "" })) };
    },
  }),
};

// ---------------------------------------------------------------------------
// Jobs tick (foundation-ticks): overdue re-send reviews; deposits below what the tier needs
// ---------------------------------------------------------------------------
export async function agentPermTick(ctx: Ctx): Promise<{ overdue: number; short: number; downgraded: number }> {
  const out = { overdue: 0, short: 0, downgraded: 0 };
  if (!permOn(ctx)) return out;
  const due = sq(ctx).query("SELECT * FROM agent_resends WHERE status = 'pending_review' AND review_due_at <= ?").all(now()) as ResendRow[];
  for (const r of due) {
    out.overdue++;
    await emitAlert(ctx, "agent_resend_review_due", { subject: `【AI基地】合作伙伴补发复核到期 ${r.order_id}`, body: `合作伙伴 #${r.agent_id} 的补发 ${r.id}（${yuanText(r.amount_fen)}）已满 7 天还没复核，钱还冻结在保证金里。请到后台「${moreMenu("合作伙伴和批发 › 合作伙伴")}」的「权限和分级 › 补发复核」决定退回或扣除。`, todo: { orderId: r.order_id, title: `合作伙伴补发复核到期 ${r.order_id}`, detail: r.id } });
  }
  if (!tiersOn(ctx)) return out;
  const rows = sq(ctx).query("SELECT agent_id, tier, deposit_short_since FROM agent_perm_state WHERE tier != 'basic'").all() as { agent_id: number; tier: string; deposit_short_since: number | null }[];
  for (const s of rows) {
    if (!isTier(s.tier)) continue;
    const need = depositRequired(ctx, s.agent_id, s.tier);
    const have = depositLocked(ctx, s.agent_id);
    if (have >= need) { if (s.deposit_short_since) setDepositShortSince(ctx, s.agent_id, null); continue; }
    out.short++;
    if (!s.deposit_short_since) {
      setDepositShortSince(ctx, s.agent_id, now());
      await mailAgent(ctx, s.agent_id, "保证金不足，请 7 天内补齐", `你现在是「${TIER_LABEL[s.tier]}」级，保证金要 ${yuanText(need)}，现在只有 ${yuanText(have)}。请 7 天内补齐（USDT 或对公转账），否则会自动降级。`, `agent:${s.agent_id}`);
      await emitAlert(ctx, "agent_deposit_short", { subject: `【AI基地】合作保证金不足 #${s.agent_id}`, body: `合作伙伴 #${s.agent_id}（${TIER_LABEL[s.tier]}）保证金 ${yuanText(have)}，要求 ${yuanText(need)}。已提醒合作伙伴 7 天内补齐。`, todo: { title: `合作保证金不足 #${s.agent_id}`, detail: `${yuanText(have)} / ${yuanText(need)}` } });
    } else if (now() - s.deposit_short_since >= 7 * 86_400_000) {
      // down to the highest tier the deposit still covers
      let to: Tier = "basic";
      for (const t of TIERS) if (TIER_RANK[t] < TIER_RANK[s.tier] && have >= depositRequired(ctx, s.agent_id, t)) to = t;
      setTier(ctx, s.agent_id, to, "system", `保证金不足满 7 天（${yuanText(have)} / ${yuanText(need)}）`);
      out.downgraded++;
      await mailAgent(ctx, s.agent_id, `级别已降为「${TIER_LABEL[to]}」`, `保证金不足满 7 天，级别已自动从「${TIER_LABEL[s.tier]}」降为「${TIER_LABEL[to]}」。补齐后可以重新申请。`, `agent:${s.agent_id}`);
      await emitAlert(ctx, "agent_deposit_short", { subject: `【AI基地】合作伙伴自动降级 #${s.agent_id}`, body: `合作伙伴 #${s.agent_id} 保证金不足满 7 天，已从「${TIER_LABEL[s.tier]}」降为「${TIER_LABEL[to]}」。` });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// AI 客服: a handoff on an agent's site goes to the agent too (certified+, agent opted in)
// ---------------------------------------------------------------------------
export async function notifyAgentHandoff(ctx: Ctx, agentRef: string, email: string, note: string): Promise<boolean> {
  try {
    if (!agentRef || !permOn(ctx)) return false;
    const a = sq(ctx).query("SELECT id, name, ref_code AS refCode, status FROM agents WHERE ref_code = ? AND status = 'approved'").get(agentRef) as AgentLike | null;
    if (!a) return false;
    const agentId = a.id;
    if (!agentState(ctx, agentId).handoffOptIn) return false;
    const can = await agentCan(ctx, a, "ai.handoff", { quiet: true });
    if (!can.ok) return false;
    await mailAgent(ctx, agentId, "顾客在你的店找人工客服", `一位顾客在你的店里找人工客服。\n顾客邮箱：${email}\n留言：${note || "（没有留言）"}\n请尽快联系顾客。不要向顾客索要卡密、密码或验证码。`, `handoff:${agentId}`);
    logOp(ctx, { agentId, action: "aiSupportHandoff", perm: "ai.handoff", result: "ok", detail: { forwarded: true } });
    return true;
  } catch (e) {
    console.error("[agent_perm] handoff forward failed:", e);
    return false;
  }
}

export { isTier };
