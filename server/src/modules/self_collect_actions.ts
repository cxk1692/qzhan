// 合作分站自有收款 · 接口 (L5; docs/refactor/phase5-self-collect.md).
//
// Agent portal (secretKey = the agent's session; money and receiving details need a password + TOTP session):
//   agentScOverview, agentScLedger, agentScOrders, agentScStatement, agentScComplaints
//   agentScConfirm (QR order, daily first TOTP, limits), agentScCancel, agentScReplyComplaint
//   agentScUploadQr / agentScRequestUsdtAddress / agentScSaveGateway (TOTP, emails, 24 h) and agentScSelfTest
//   agentScTransferCommission (分成转进余额)
// Storefront: scCheckoutMethods, scOrderPayInfo, scSubmitPayerNote, scFileComplaint
//   adminScFreeze, adminScUnfreeze, adminScOrders, adminScConfirmManual (override), adminScRetryFunding,
//   adminScReturnShare, adminScComplaints, adminScCompensate, adminScCloseComplaint, adminScSetInstanceOwner,
//   adminScSaveReceiving (代填收款资料)
// Merged into the action table in server.ts.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { audit, checkScope, findAgentBySecret, verifyOrderLookup } from "../actions";
import { currentRequest, isSessionToken, stepUp } from "../auth";
import * as schema from "../schema";
import { defineAction, z, type Ctx } from "../space-sdk";
import { auditRow, now, randomId, sq } from "../core/db";
import { siteBase } from "../core/brand";
import { defaultAlertEmail } from "../core/hosted";
import { balanceMove } from "../core/ledgers";
import { allowedMethods } from "../core/allowed_methods";
import { pendingChanges, registerDelayedApplier, requestDelayedChange } from "../core/delayed_change";
import { depositRefund } from "../core/agent_deposit";
import { settingValue } from "../core/settings_registry";
import { sealSecret } from "../plugins/secrets";
import { sniffImage, stripImageMetadata, IMAGE_MIME } from "../image_clean";
import { USDT_CHAINS, isChainKey, type ChainKey } from "../chain/constants";
import { addressRows, pendingAddressChanges, requestAddressChange } from "../chain/engine";
import {
  MANUAL_WAIT, SC_METHODS, SC_METHOD_LABEL, activeQr, agentInstances, agentLite, cancelManual, compensate, confirmManual, ensureProfile, freezeAgent, gatewayFingerprint,
  isQrMethodKey, limitsOf, newSelfTest, profileMethods, profileOf, readiness, rejectComplaint, replyComplaint, retryFunding, returnShare, scBeijingDayStart, scOn,
  scOrder, scRuleKey, sellerForRequest, specRefusal, unfreezeAgent, usedToday, fileComplaint, isScMethod, type ScMethod,
  PREPAY_ACCOUNT, depositHeldFen, depositRequiredFen, prepayOf, recordAgentTopup,
} from "./self_collect";

const SESSION_REQUIRED = "session_required: 自有收款要用「邮箱 + 密码 + 动态验证码」登录合作后台后操作";
const yuan = (fen: number) => (Math.round(fen) / 100).toFixed(2);
const fenOf = (y: number) => Math.round(y * 100);

type AgentAuth = { ok: true; agent: { id: number; name: string; email: string } } | { ok: false; reason: string };
/** The agent behind the key; `money`: only a password + TOTP session, with a fresh TOTP. */
async function agentAuth(ctx: Ctx, secretKey: string | undefined, opts: { session?: boolean; totp?: boolean } = {}): Promise<AgentAuth> {
  const key = String(secretKey ?? "");
  if (!key) return { ok: false, reason: "not_logged_in: 还没登录或登录已失效" };
  const agent = await findAgentBySecret(ctx.db<typeof schema>(), key);
  if (!agent) return { ok: false, reason: "invalid_key" };
  if ((opts.session || opts.totp) && !isSessionToken(key)) return { ok: false, reason: SESSION_REQUIRED };
  if (opts.totp) {
    const s = await stepUp(ctx, key);
    if (!s.ok) return { ok: false, reason: s.reason };
  }
  return { ok: true, agent: { id: agent.id, name: agent.name, email: agent.email } };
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
const ownerNotify = (ctx: Ctx) => settingValue(ctx, "alert_email") || defaultAlertEmail();

// ---- receiving details: QR codes and gateway instances (24 h, delayed-change module) ---------------

const QR_DIR = () => join(process.env.SA_PUBLIC_DIR ?? join(import.meta.dir, "..", "..", "public"), "agent-qr");
async function saveQrImage(agentId: number, mime: string, dataBase64: string): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
  let buf: Buffer;
  try { buf = Buffer.from(dataBase64, "base64"); } catch { return { ok: false, reason: "bad_image: 图片读不出来" }; }
  if (buf.length === 0 || buf.length > 2 * 1024 * 1024) return { ok: false, reason: "bad_size: 图片最大 2MB" };
  const kind = sniffImage(buf);
  if (!kind || IMAGE_MIME[kind] !== mime) return { ok: false, reason: "bad_image: 只能传 png / jpg / webp 图片" };
  const clean = stripImageMetadata(kind, buf);
  if (!clean) return { ok: false, reason: "bad_image: 图片读不出来" };
  const file = `agent-${agentId}-${randomId("q", 16).slice(2).toLowerCase()}.${kind}`;
  try {
    await mkdir(QR_DIR(), { recursive: true });
    await writeFile(join(QR_DIR(), file), clean);
  } catch (e) { return { ok: false, reason: `write_failed: ${e instanceof Error ? e.message : "io"}` }; }
  return { ok: true, url: `/agent-qr/${file}` };
}
async function requestQr(ctx: Ctx, agentId: number, o: { kind: "qr_alipay" | "qr_wechat"; payeeName: string; mime: string; dataBase64: string; requestedBy: string }) {
  const name = o.payeeName.trim();
  if (name.length < 1) return { ok: false as const, reason: "payee_required: 请填收款人名字（顾客付款时能看到的名字）" };
  const img = await saveQrImage(agentId, o.mime, o.dataBase64);
  if (!img.ok) return img;
  const a = agentLite(ctx, agentId);
  return requestDelayedChange(ctx, {
    kind: "agent_sc_qr", owner: { kind: "agent", id: agentId }, requestedBy: o.requestedBy, totpVerified: true,
    notify: [a?.email ?? "", ownerNotify(ctx)],
    payload: { agentId, kind: o.kind, payeeName: name.slice(0, 60), imageUrl: img.url },
    summary: `合作伙伴 ${a?.name ?? agentId} 的${SC_METHOD_LABEL[o.kind]}：收款人「${name.slice(0, 60)}」（新图片）`,
  });
}
registerDelayedApplier("agent_sc_qr", (ctx, p, row) => {
  const agentId = Number(p.agentId), kind = String(p.kind);
  if (!(agentId > 0) || (kind !== "qr_alipay" && kind !== "qr_wechat")) throw new Error("bad_payload");
  sq(ctx).query("UPDATE agent_sc_accounts SET status = 'retired', retired_at = ? WHERE agent_id = ? AND kind = ? AND status = 'active'").run(now(), agentId, kind);
  sq(ctx).query("INSERT INTO agent_sc_accounts (agent_id, kind, payee_name, image_url, status, change_id, created_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(agentId, kind, String(p.payeeName ?? ""), String(p.imageUrl ?? ""), row.id, row.requested_at, now());
});

const gatewayInput = z.object({
  type: z.enum(["alipay_wap", "xunhu", "zpay"]),
  instanceKey: z.string().max(80).default(""),
  name: z.string().max(60).default(""),
  appId: z.string().max(80).default(""), alipayPublicKey: z.string().max(4000).default(""), privateKey: z.string().max(8000).default(""),
  apiKey: z.string().max(200).default(""), apiSecret: z.string().max(400).default(""),
  gateway: z.string().max(200).default(""),
});
type GatewayInput = z.output<typeof gatewayInput>;
async function requestGateway(ctx: Ctx, agentId: number, g: GatewayInput, requestedBy: string) {
  const a = agentLite(ctx, agentId);
  const gw = g.gateway.trim().replace(/\/+$/, "");
  if (gw && !/^https:\/\//.test(gw) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(gw + "/")) return { ok: false as const, reason: "bad_gateway: 网关地址必须是 https 开头（一般留空）" };
  if (g.instanceKey) {
    const own = sq(ctx).query("SELECT type, owner_agent_id FROM api_instances WHERE key = ?").get(g.instanceKey) as { type: string; owner_agent_id: number } | null;
    if (!own || own.owner_agent_id !== agentId || own.type !== g.type) return { ok: false as const, reason: "not_found: 没有这个收款账号" };
  }
  if (g.type === "alipay_wap") {
    if (!g.instanceKey && (!g.appId.trim() || !g.privateKey.trim() || !g.alipayPublicKey.trim())) return { ok: false as const, reason: "keys_required: 请填 APPID、应用私钥和支付宝公钥" };
    const { alipayConfigFrom } = await import("../alipay");
    if (g.appId.trim() && g.privateKey.trim()) {
      const chk = alipayConfigFrom({ appId: g.appId, privateKey: g.privateKey, publicKey: g.alipayPublicKey, gateway: gw });
      if (!chk.ok) return { ok: false as const, reason: `bad_keys: ${chk.reason}` };
    }
  } else if (!g.instanceKey && (!g.apiKey.trim() || !g.apiSecret.trim())) return { ok: false as const, reason: "keys_required: 请填商户号和密钥" };
  const label = g.type === "alipay_wap" ? "支付宝（官方）" : g.type === "xunhu" ? "虎皮椒" : "ZPay";
  return requestDelayedChange(ctx, {
    kind: "agent_sc_gateway", owner: { kind: "agent", id: agentId }, requestedBy, totpVerified: true,
    notify: [a?.email ?? "", ownerNotify(ctx)],
    payload: { agentId, ...g, gateway: gw },
    summary: `合作伙伴 ${a?.name ?? agentId} 的${label}收款账号${g.instanceKey ? "修改" : "新增"}${g.appId ? `（APPID ${g.appId.trim()}）` : ""}；生效后要先自检通过才能收款`,
  });
}
registerDelayedApplier("agent_sc_gateway", (ctx, p) => {
  const agentId = Number(p.agentId);
  const type = String(p.type);
  if (!(agentId > 0) || !["alipay_wap", "xunhu", "zpay"].includes(type)) throw new Error("bad_payload");
  const key = String(p.instanceKey ?? "");
  const prev = key ? sq(ctx).query("SELECT key, config_json, base_url, name FROM api_instances WHERE key = ? AND owner_agent_id = ?").get(key, agentId) as { key: string; config_json: string; base_url: string; name: string } | null : null;
  if (key && !prev) throw new Error("instance_gone");
  let cfg: Record<string, unknown> = {};
  try { cfg = JSON.parse(prev?.config_json || "{}"); } catch { cfg = {}; }
  delete cfg.self_test; delete cfg.sc_self_test; // new keys: the self-check must run again
  if (type === "alipay_wap") {
    if (String(p.appId ?? "").trim()) cfg.app_id = String(p.appId).trim();
    if (String(p.alipayPublicKey ?? "").trim()) cfg.alipay_public_key = String(p.alipayPublicKey).trim();
    if (String(p.privateKey ?? "").trim()) cfg.api_secret_enc = sealSecret(String(p.privateKey).trim());
    cfg.daily_limit = cfg.daily_limit ?? 0;
  } else {
    if (String(p.apiKey ?? "").trim()) cfg.api_key_enc = sealSecret(String(p.apiKey).trim());
    if (String(p.apiSecret ?? "").trim()) cfg.api_secret_enc = sealSecret(String(p.apiSecret).trim());
  }
  const base = String(p.gateway ?? "");
  const a = agentLite(ctx, agentId);
  const name = String(p.name ?? "").trim() || `合作伙伴${a?.ref_code ?? agentId}-${type}`;
  if (prev) {
    sq(ctx).query("UPDATE api_instances SET config_json = ?, base_url = ?, name = ?, test_status = 'untested', last_test_ok = 0 WHERE key = ?").run(JSON.stringify(cfg), base, name, prev.key);
  } else {
    let k = `agent${agentId}-${type.replace("_", "")}`;
    for (let n = 2; sq(ctx).query("SELECT 1 FROM api_instances WHERE key = ?").get(k); n++) k = `agent${agentId}-${type.replace("_", "")}-${n}`;
    let nm = name;
    for (let n = 2; sq(ctx).query("SELECT 1 FROM api_instances WHERE name = ?").get(nm); n++) nm = `${name}-${n}`;
    sq(ctx).query(`INSERT INTO api_instances (key, name, type, enabled, env_ref, config_json, mode, capabilities_json, test_status, base_url, auth_type, timeout_sec, retry_count, notes, status, last_test_ok, owner_agent_id)
      VALUES (?, ?, ?, 1, '', ?, 'live', '{}', 'untested', ?, 'none', 15, 0, '合作伙伴自有收款', 'enabled', 0, ?)`).run(k, nm, type, JSON.stringify(cfg), base, agentId);
  }
});

async function selfTest(ctx: Ctx, agentId: number, instanceKey: string): Promise<{ ok: boolean; reason: string; payUrl: string }> {
  const R = await import("../plugins/registry");
  const row = await R.loadInstance(ctx, instanceKey);
  if (!row || Number((row as { ownerAgentId?: number }).ownerAgentId ?? 0) !== agentId) return { ok: false, reason: "not_found: 没有这个收款账号", payUrl: "" };
  const inst = R.instanceInfo(ctx, row);
  if (row.type === "alipay_wap") {
    const { alipayStatusOf } = await import("../plugins/adapters/payments");
    const { tradeQuery } = await import("../alipay");
    const st = alipayStatusOf(inst);
    const record = async (ok: boolean, reason: string) => {
      const fresh = sq(ctx).query("SELECT config_json, base_url FROM api_instances WHERE key = ?").get(instanceKey) as { config_json: string; base_url: string };
      const c = JSON.parse(fresh.config_json || "{}") as Record<string, unknown>;
      const { createHash } = await import("node:crypto");
      const fp = createHash("sha256").update([c.app_id, c.alipay_public_key, c.api_secret_enc ?? c.api_secret, fresh.base_url].map((v) => String(v ?? "")).join("\n")).digest("hex").slice(0, 16);
      sq(ctx).query("UPDATE api_instances SET config_json = ?, last_test_at = ?, last_test_ok = ?, test_status = ? WHERE key = ?").run(JSON.stringify({ ...c, self_test: { ok, at: now(), reason, fp } }), now(), ok ? 1 : 0, ok ? "passed" : "failed", instanceKey);
    };
    if (!st.ok) { await record(false, `没配好：${st.reason}`); return { ok: false, reason: `没配好：${st.reason}`, payUrl: "" }; }
    const q = await tradeQuery(st.cfg, `SELFTEST-${Date.now()}`);
    if (!q.ok) return { ok: false, reason: `连不上支付宝：${q.reason}`, payUrl: "" };
    const ok = q.subCode === "ACQ.TRADE_NOT_EXIST" && q.signedOk;
    const reason = ok ? "密钥和时间都正常" : `支付宝拒绝了请求或回复验不过：${q.code} ${q.subCode} ${q.subMsg}`.trim();
    await record(ok, reason);
    auditRow(ctx, `agent:${agentId}`, "self_collect.alipay_self_test", `instance:${instanceKey}`, { ok, code: q.code, subCode: q.subCode }, { operatorType: "agent", operatorId: String(agentId) });
    return { ok, reason, payUrl: "" };
  }
  // Xunhu / ZPay: one ¥0.10 payment to the agent itself; the signed callback marks the instance usable
  const adapter = R.PAYMENT_ADAPTERS[row.type];
  if (!adapter || !adapter.configured(inst)) return { ok: false, reason: "not_configured: 密钥还没填好", payUrl: "" };
  const t = newSelfTest(ctx, agentId, instanceKey);
  const base = (process.env.PAY_NOTIFY_BASE || siteBase()).replace(/\/+$/, "");
  const res = await adapter.create({ inst, orderId: t.testId, subject: "收款账号自检", payable: t.amountYuan, variant: "", notifyUrl: `${base}/pay/notify/${encodeURIComponent(instanceKey)}`, returnUrl: `${siteBase()}/` });
  if (!res.ok) return { ok: false, reason: res.reason, payUrl: "" };
  return { ok: true, reason: "pay_to_test: 请用这个链接付 ¥0.10（钱进你自己的账号），回调验签通过就算自检通过", payUrl: res.payUrl };
}

// ---- shapes ------------------------------------------------------------------------------------

const methodState = z.object({ method: z.string(), label: z.string(), ticked: z.boolean(), ready: z.boolean(), why: z.string(), instanceKey: z.string() });
const readinessShape = z.object({ on: z.boolean(), enabled: z.boolean(), frozen: z.boolean(), depositOk: z.boolean(), depositHeldFen: z.number(), depositRequiredFen: z.number(), availableFen: z.number(), frozenFen: z.number(), methods: z.array(methodState), usable: z.array(z.string()), why: z.string() });
const limitsShape = z.object({ tier: z.number(), ordersDay: z.number(), fenDay: z.number(), qtySpecDay: z.number() });
const ledgerRow = z.object({ id: z.number(), account: z.string(), bucket: z.string(), fen: z.number(), kind: z.string(), ref: z.string(), note: z.string(), at: z.number() });
const scOrderShape = z.object({
  orderId: z.string(), agentId: z.number(), agentName: z.string(), method: z.string(), methodLabel: z.string(), specName: z.string(), payableFen: z.number(), platformShareFen: z.number(), agentShareFen: z.number(), state: z.string(),
  orderStatus: z.string(), paymentStatus: z.string(), fulfillmentStatus: z.string(), payerNote: z.string(), confirmedBy: z.string(), confirmNote: z.string(), confirmedAt: z.number().nullable(), createdAt: z.number(), cartId: z.string(), waiting: z.boolean(),
});
const complaintShape = z.object({ id: z.string(), orderId: z.string(), agentId: z.number(), email: z.string(), reason: z.string(), status: z.string(), dueAt: z.number(), agentReply: z.string(), compensationFen: z.number(), resolveNote: z.string(), createdAt: z.number() });
const changeShape = z.object({ id: z.string(), kind: z.string(), summary: z.string(), effectiveAt: z.number() });

type OrderJoin = { order_id: string; agent_id: number; method: string; payable_fen: number; platform_share_fen: number; agent_share_fen: number; state: string; payer_note: string; confirmed_by: string; confirm_note: string; confirmed_at: number | null; created_at: number; cart_id: string | null; spec_name: string | null; status: string | null; payment_status: string | null; fulfillment_status: string | null; agent_name: string | null };
function orderOut(r: OrderJoin) {
  return {
    orderId: r.order_id, agentId: r.agent_id, agentName: r.agent_name ?? "", method: r.method, methodLabel: isScMethod(r.method) ? SC_METHOD_LABEL[r.method] : r.method, specName: r.spec_name ?? "",
    payableFen: r.payable_fen, platformShareFen: r.platform_share_fen, agentShareFen: r.agent_share_fen, state: r.state,
    orderStatus: r.status ?? "", paymentStatus: r.payment_status ?? "", fulfillmentStatus: r.fulfillment_status ?? "", payerNote: r.payer_note, confirmedBy: r.confirmed_by, confirmNote: r.confirm_note,
    confirmedAt: r.confirmed_at, createdAt: r.created_at, cartId: r.cart_id ?? "", waiting: r.payment_status === MANUAL_WAIT && r.status === "已提交",
  };
}
const ORDER_SQL = `SELECT s.*, o.spec_name, o.status, o.payment_status, o.fulfillment_status, a.name AS agent_name FROM agent_sc_orders s LEFT JOIN orders o ON o.id = s.order_id LEFT JOIN agents a ON a.id = s.agent_id`;
function ledgerRows(ctx: Ctx, agentId: number, limit = 200) {
  return (sq(ctx).query("SELECT id, account_kind, bucket, cny_fen, kind, ref, note, created_at FROM balance_ledger WHERE account_kind IN ('agent_prepay','agent_deposit') AND account_id = ? ORDER BY id DESC LIMIT ?").all(String(agentId), limit) as { id: number; account_kind: string; bucket: string; cny_fen: number; kind: string; ref: string; note: string; created_at: number }[])
    .map((r) => ({ id: r.id, account: r.account_kind === "agent_deposit" ? "保证金" : "预存", bucket: r.bucket, fen: r.cny_fen, kind: r.kind, ref: r.ref, note: r.note, at: r.created_at }));
}
function complaintOut(r: { id: string; order_id: string; agent_id: number; email: string; reason: string; status: string; due_at: number; agent_reply: string; compensation_fen: number; resolve_note: string; created_at: number }, maskEmail = false) {
  const email = maskEmail ? r.email.replace(/^(.).*(@.*)$/, "$1***$2") : r.email;
  return { id: r.id, orderId: r.order_id, agentId: r.agent_id, email, reason: r.reason, status: r.status, dueAt: r.due_at, agentReply: r.agent_reply, compensationFen: r.compensation_fen, resolveNote: r.resolve_note, createdAt: r.created_at };
}
function changesOf(ctx: Ctx, agentId: number) {
  const mine = pendingChanges(ctx, { kind: "agent", id: agentId }).filter((c) => c.kind === "agent_sc_qr" || c.kind === "agent_sc_gateway" || c.kind === "usdt_address");
  return mine.map((c) => ({ id: c.id, kind: c.kind, summary: c.summary, effectiveAt: c.effective_at }));
}
async function instancesOut(ctx: Ctx, agentId: number) {
  const out: { key: string; type: string; name: string; enabled: boolean; selfTestOk: boolean }[] = [];
  for (const r of agentInstances(ctx, agentId)) {
    const c = (() => { try { return JSON.parse(r.config_json || "{}") as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
    const t = (r.type === "alipay_wap" ? c.self_test : c.sc_self_test) as { ok?: boolean; fp?: string } | undefined;
    const ok = r.type === "alipay_wap" ? t?.ok === true : t?.ok === true && t.fp === (await gatewayFingerprint(r));
    out.push({ key: r.key, type: r.type, name: r.name, enabled: r.enabled === 1, selfTestOk: ok });
  }
  return out;
}

async function customerOrder(ctx: Ctx, orderId: string, email: string, password: string) {
  const db = ctx.db<typeof schema>();
  const o = (await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)))[0];
  if (!o || o.email.trim().toLowerCase() !== email.trim().toLowerCase() || !(await verifyOrderLookup(db, o, password))) return null;
  return o;
}

// ---- actions -------------------------------------------------------------------------------------

export const SelfCollectActions = {
  // ======== agent portal ========
  agentScOverview: defineAction({
    request: z.object({ secretKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), visible: z.boolean(), sessionLogin: z.boolean(), readiness: readinessShape.nullable(), limits: limitsShape.nullable(),
      used: z.object({ orders: z.number(), fen: z.number() }).nullable(), tierUpgradeDays: z.number(),
      qr: z.array(z.object({ kind: z.string(), payeeName: z.string(), imageUrl: z.string(), activatedAt: z.number().nullable() })),
      usdt: z.array(z.object({ chain: z.string(), network: z.string(), address: z.string(), status: z.string() })), usdtChains: z.array(z.object({ key: z.string(), label: z.string() })),
      instances: z.array(z.object({ key: z.string(), type: z.string(), name: z.string(), enabled: z.boolean(), selfTestOk: z.boolean() })),
      pendingChanges: z.array(changeShape), waitingCount: z.number(), openComplaints: z.number(),
    }),
    async handler(ctx, args) {
      const empty = { visible: false, sessionLogin: false, readiness: null, limits: null, used: null, tierUpgradeDays: 0, qr: [], usdt: [], usdtChains: [], instances: [], pendingChanges: [], waitingCount: 0, openComplaints: 0 };
      const a = await agentAuth(ctx, args.secretKey);
      if (!a.ok) return { ok: false, reason: a.reason, ...empty };
      const p = profileOf(ctx, a.agent.id);
      if (!scOn(ctx) || !p || p.enabled !== 1) return { ok: true, reason: "off", ...empty };
      const used = usedToday(ctx, a.agent.id);
      return {
        ok: true, reason: "ok", visible: true, sessionLogin: isSessionToken(args.secretKey), readiness: await readiness(ctx, a.agent.id), limits: limitsOf(ctx, a.agent.id),
        used: { orders: used.orders, fen: used.fen }, tierUpgradeDays: Number(settingValue(ctx, "agent_sc_tier_upgrade_days")) || 30,
        qr: (["qr_alipay", "qr_wechat"] as const).map((k) => activeQr(ctx, a.agent.id, k)).filter((x) => !!x).map((x) => ({ kind: x!.kind, payeeName: x!.payee_name, imageUrl: x!.image_url, activatedAt: x!.activated_at })),
        usdt: addressRows(ctx, `agent:${a.agent.id}`).filter((r) => r.status === "active").map((r) => ({ chain: r.chain, network: isChainKey(r.chain) ? USDT_CHAINS[r.chain].label : r.chain, address: r.address, status: r.status })),
        usdtChains: (["bsc", "plasma", "polygon", "arbitrum"] as ChainKey[]).map((k) => ({ key: k, label: USDT_CHAINS[k].label })),
        instances: await instancesOut(ctx, a.agent.id),
        pendingChanges: [...changesOf(ctx, a.agent.id), ...pendingAddressChanges(ctx, `agent:${a.agent.id}`).filter((c) => !changesOf(ctx, a.agent.id).some((x) => x.id === c.id)).map((c) => ({ id: c.id, kind: c.kind, summary: c.summary, effectiveAt: c.effective_at }))],
        waitingCount: (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_sc_orders s JOIN orders o ON o.id = s.order_id WHERE s.agent_id = ? AND o.status = '已提交' AND o.payment_status = ? AND o.voided = 0").get(a.agent.id, MANUAL_WAIT) as { n: number }).n,
        openComplaints: (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_sc_complaints WHERE agent_id = ? AND status IN ('open','escalated')").get(a.agent.id) as { n: number }).n,
      };
    },
  }),

  agentScLedger: defineAction({
    request: z.object({ secretKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), availableFen: z.number(), frozenFen: z.number(), depositFen: z.number(), depositRequiredFen: z.number(), rows: z.array(ledgerRow) }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey);
      if (!a.ok) return { ok: false, reason: a.reason, availableFen: 0, frozenFen: 0, depositFen: 0, depositRequiredFen: 0, rows: [] };
      if (!scOn(ctx) || profileOf(ctx, a.agent.id)?.enabled !== 1) return { ok: false, reason: "self_collect_off", availableFen: 0, frozenFen: 0, depositFen: 0, depositRequiredFen: 0, rows: [] };
      const b = prepayOf(ctx, a.agent.id);
      return { ok: true, reason: "ok", availableFen: b.availableFen, frozenFen: b.frozenFen, depositFen: depositHeldFen(ctx, a.agent.id), depositRequiredFen: depositRequiredFen(ctx, a.agent.id), rows: ledgerRows(ctx, a.agent.id) };
    },
  }),

  agentScOrders: defineAction({
    request: z.object({ secretKey: z.string().optional(), filter: z.enum(["waiting", "all"]).default("waiting") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), orders: z.array(scOrderShape) }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey);
      if (!a.ok) return { ok: false, reason: a.reason, orders: [] };
      if (!scOn(ctx) || profileOf(ctx, a.agent.id)?.enabled !== 1) return { ok: false, reason: "self_collect_off", orders: [] };
      const rows = (args.filter === "waiting"
        ? sq(ctx).query(`${ORDER_SQL} WHERE s.agent_id = ? AND o.status = '已提交' AND o.payment_status = ? AND o.voided = 0 ORDER BY s.created_at`).all(a.agent.id, MANUAL_WAIT)
        : sq(ctx).query(`${ORDER_SQL} WHERE s.agent_id = ? ORDER BY s.created_at DESC LIMIT 300`).all(a.agent.id)) as OrderJoin[];
      return { ok: true, reason: "ok", orders: rows.map(orderOut) };
    },
  }),

  agentScConfirm: defineAction({
    request: z.object({ secretKey: z.string().optional(), orderId: z.string().min(1).max(80), payerNote: z.string().max(200).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), delivered: z.boolean() }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey, { session: true });
      if (!a.ok) return { ok: false, reason: a.reason, delivered: false };
      // the first confirmation of each (Beijing) day needs a fresh TOTP
      const s = currentRequest()?.session;
      if (!s?.totpVerifiedAt || s.totpVerifiedAt < scBeijingDayStart()) return { ok: false, reason: "step_up_required: 今天第一次确认收款，请先输入动态验证码（authStepUp）", delivered: false };
      const r = await confirmManual(ctx, { orderId: args.orderId, by: "agent", agentId: a.agent.id, note: args.payerNote, ip: currentRequest()?.ip ?? "", who: `agent:${a.agent.id}` });
      ctx.invalidateQueries();
      return { ok: r.ok, reason: r.reason, delivered: !!r.delivered };
    },
  }),

  agentScCancel: defineAction({
    request: z.object({ secretKey: z.string().optional(), orderId: z.string().min(1).max(80), reason: z.string().max(200).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey, { session: true });
      if (!a.ok) return a;
      const r = await cancelManual(ctx, args.orderId, a.agent.id, args.reason || "没收到款");
      ctx.invalidateQueries();
      return r;
    },
  }),

  agentScUploadQr: defineAction({
    request: z.object({ secretKey: z.string().optional(), kind: z.enum(["qr_alipay", "qr_wechat"]), payeeName: z.string().max(60), mime: z.enum(["image/png", "image/jpeg", "image/webp"]), dataBase64: z.string().min(1).max(2900000) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.string(), effectiveAt: z.number() }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey, { totp: true });
      if (!a.ok) return { ok: false, reason: a.reason, id: "", effectiveAt: 0 };
      if (!scOn(ctx) || profileOf(ctx, a.agent.id)?.enabled !== 1) return { ok: false, reason: "self_collect_off", id: "", effectiveAt: 0 };
      const r = await requestQr(ctx, a.agent.id, { kind: args.kind, payeeName: args.payeeName, mime: args.mime, dataBase64: args.dataBase64, requestedBy: `agent:${a.agent.id}` });
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: "requested", id: r.id, effectiveAt: r.effectiveAt } : { ok: false, reason: r.reason, id: "", effectiveAt: 0 };
    },
  }),

  agentScRequestUsdtAddress: defineAction({
    request: z.object({ secretKey: z.string().optional(), action: z.enum(["add", "replace", "retire"]), chains: z.array(z.string()).min(1).max(4), address: z.string().max(60), replaceAddress: z.string().max(60).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.string(), effectiveAt: z.number() }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey, { totp: true });
      if (!a.ok) return { ok: false, reason: a.reason, id: "", effectiveAt: 0 };
      if (!scOn(ctx) || profileOf(ctx, a.agent.id)?.enabled !== 1) return { ok: false, reason: "self_collect_off", id: "", effectiveAt: 0 };
      if (!args.chains.every((c) => ["bsc", "plasma", "polygon", "arbitrum"].includes(c))) return { ok: false, reason: "bad_chain: 只能选 BSC / Plasma / Polygon / Arbitrum", id: "", effectiveAt: 0 };
      const r = await requestAddressChange(ctx, { owner: `agent:${a.agent.id}`, chains: args.chains as ChainKey[], address: args.address, action: args.action, replaceAddress: args.replaceAddress }, { requestedBy: `agent:${a.agent.id}`, totpVerified: true, notify: [a.agent.email, ownerNotify(ctx)] });
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: "requested", id: r.id, effectiveAt: r.effectiveAt } : { ok: false, reason: r.reason, id: "", effectiveAt: 0 };
    },
  }),

  agentScSaveGateway: defineAction({
    request: gatewayInput.extend({ secretKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.string(), effectiveAt: z.number() }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey, { totp: true });
      if (!a.ok) return { ok: false, reason: a.reason, id: "", effectiveAt: 0 };
      if (!scOn(ctx) || profileOf(ctx, a.agent.id)?.enabled !== 1) return { ok: false, reason: "self_collect_off", id: "", effectiveAt: 0 };
      const { secretKey: _k, ...g } = args;
      const r = await requestGateway(ctx, a.agent.id, g, `agent:${a.agent.id}`);
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: "requested", id: r.id, effectiveAt: r.effectiveAt } : { ok: false, reason: r.reason, id: "", effectiveAt: 0 };
    },
  }),

  agentScSelfTest: defineAction({
    request: z.object({ secretKey: z.string().optional(), instanceKey: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), payUrl: z.string() }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey, { session: true });
      if (!a.ok) return { ok: false, reason: a.reason, payUrl: "" };
      const r = await selfTest(ctx, a.agent.id, args.instanceKey);
      ctx.invalidateQueries();
      return r;
    },
  }),

  agentScComplaints: defineAction({
    request: z.object({ secretKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), complaints: z.array(complaintShape) }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey);
      if (!a.ok) return { ok: false, reason: a.reason, complaints: [] };
      const rows = sq(ctx).query("SELECT * FROM agent_sc_complaints WHERE agent_id = ? ORDER BY created_at DESC LIMIT 100").all(a.agent.id) as Parameters<typeof complaintOut>[0][];
      return { ok: true, reason: "ok", complaints: rows.map((r) => complaintOut(r, true)) };
    },
  }),

  agentScReplyComplaint: defineAction({
    request: z.object({ secretKey: z.string().optional(), id: z.string().min(1).max(40), reply: z.string().min(2).max(1000) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey, { session: true });
      if (!a.ok) return a;
      return replyComplaint(ctx, args.id, a.agent.id, args.reply);
    },
  }),

  // 对账单：每周两栏 — 平台收款（分成走周结打款）和自收款（钱已在合作伙伴手里，平台应得从余额扣）
  agentScStatement: defineAction({
    request: z.object({ secretKey: z.string().optional(), weeks: z.number().int().min(1).max(26).default(8) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), weeks: z.array(z.object({ weekStart: z.number(), platformCollectedCommissionFen: z.number(), selfOrders: z.number(), selfPayableFen: z.number(), selfPlatformShareFen: z.number(), selfAgentShareFen: z.number() })) }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey);
      if (!a.ok) return { ok: false, reason: a.reason, weeks: [] };
      const week = 7 * 86400_000;
      const start0 = scBeijingDayStart() - ((new Date(now() + 8 * 3600_000).getUTCDay() + 6) % 7) * 86400_000; // Monday, Beijing
      const out = [];
      for (let i = 0; i < args.weeks; i++) {
        const from = start0 - i * week, to = from + week;
        const self = sq(ctx).query("SELECT COUNT(*) AS n, COALESCE(SUM(payable_fen),0) AS p, COALESCE(SUM(platform_share_fen),0) AS s, COALESCE(SUM(agent_share_fen),0) AS g FROM agent_sc_orders WHERE agent_id = ? AND state IN ('deducted','clawed') AND updated_at >= ? AND updated_at < ?").get(a.agent.id, from, to) as { n: number; p: number; s: number; g: number };
        const plat = sq(ctx).query("SELECT COALESCE(SUM(CAST(ROUND(CAST(commission_cny AS REAL) * 100) AS INTEGER)),0) AS f FROM agent_commissions WHERE agent_id = ? AND status != 'voided' AND created_at >= ? AND created_at < ?").get(a.agent.id, from, to) as { f: number };
        out.push({ weekStart: from, platformCollectedCommissionFen: Number(plat.f), selfOrders: self.n, selfPayableFen: Number(self.p), selfPlatformShareFen: Number(self.s), selfAgentShareFen: Number(self.g) });
      }
      return { ok: true, reason: "ok", weeks: out };
    },
  }),

  // 分成转进余额：交付后已可结算、还没进结算单的分成，转成预存余额（不再进周结打款）
  agentScTransferCommission: defineAction({
    request: z.object({ secretKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), movedFen: z.number(), rows: z.number() }),
    async handler(ctx, args) {
      const a = await agentAuth(ctx, args.secretKey, { totp: true });
      if (!a.ok) return { ok: false, reason: a.reason, movedFen: 0, rows: 0 };
      if (!scOn(ctx) || profileOf(ctx, a.agent.id)?.enabled !== 1) return { ok: false, reason: "self_collect_off", movedFen: 0, rows: 0 };
      const { payableReverseSource } = await import("../core/ledgers");
      const { tx } = await import("../core/db");
      const res = tx(ctx, () => {
        // the commission rows the weekly settlement would pay: accrued, not in a settlement, and their payable is settleable
        const rows = sq(ctx).query(`SELECT c.id, c.commission_cny FROM agent_commissions c WHERE c.agent_id = ? AND c.status = 'accrued' AND c.settlement_id IS NULL
          AND EXISTS (SELECT 1 FROM payables p WHERE p.legacy_commission_id = c.id AND p.state = 'settleable' AND p.kind != 'reversal')
          AND NOT EXISTS (SELECT 1 FROM payables r WHERE r.reverses_id IN (SELECT id FROM payables WHERE legacy_commission_id = c.id))`).all(a.agent.id) as { id: string; commission_cny: string }[];
        let fen = 0, n = 0;
        for (const r of rows) {
          if (sq(ctx).query("UPDATE agent_commissions SET status = 'to_balance', voided_at = ? WHERE id = ? AND status = 'accrued' AND settlement_id IS NULL").run(now(), r.id).changes !== 1) continue;
          payableReverseSource(ctx, "", "", "转进自有收款余额", { legacyCommissionId: r.id });
          fen += Math.round(Number(r.commission_cny || 0) * 100);
          n++;
        }
        if (fen > 0) balanceMove(ctx, PREPAY_ACCOUNT(a.agent.id), "credit", { cnyFen: fen }, { ref: `commission:${n}`, note: `分成转入（${n} 笔）`, by: `agent:${a.agent.id}` });
        return { fen, n };
      });
      auditRow(ctx, `agent:${a.agent.id}`, "self_collect.commission_to_balance", `agent:${a.agent.id}`, { fen: res.fen, rows: res.n }, { operatorType: "agent", operatorId: String(a.agent.id) });
      ctx.invalidateQueries();
      return { ok: true, reason: res.n ? "moved" : "nothing_to_move", movedFen: res.fen, rows: res.n };
    },
  }),

  // ======== storefront ========
  scCheckoutMethods: defineAction({
    request: z.object({ items: z.array(z.object({ specId: z.number().int(), quantity: z.number().int().min(1).max(100).default(1) })).min(1).max(20), agentRef: z.string().optional(), amountFen: z.number().int().min(0).default(0), email: z.string().optional(), deviceCode: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), methods: z.array(z.object({ method: z.string(), label: z.string() })), notes: z.record(z.string(), z.string()) }),
    async handler(ctx, args) {
      if (!scOn(ctx)) return { ok: true, reason: "off", methods: [], notes: {} };
      const agentId = sellerForRequest(ctx, args.agentRef);
      if (agentId == null) return { ok: true, reason: "not_agent_site", methods: [], notes: {} };
      const r = await readiness(ctx, agentId);
      if (r.usable.length === 0) return { ok: true, reason: "none", methods: [], notes: {} };
      // every item of the cart must allow self-collection (no splitting)
      const notes: Record<string, string> = {};
      const units = new Map<number, number>();
      for (const it of args.items) units.set(it.specId, (units.get(it.specId) ?? 0) + it.quantity);
      for (const [specId, n] of units) {
        const spec = sq(ctx).query("SELECT id, name, inventory_mode, is_sourced AS isSourced, commission_stream AS commissionStream FROM specs WHERE id = ?").get(specId) as { id: number; name: string; inventory_mode: string; isSourced: number | null; commissionStream: string | null } | null;
        const why = spec ? specRefusal(ctx, spec, n) : "not_sellable";
        if (why) notes[String(specId)] = `「${spec?.name ?? specId}」：${why.replace(/^[a-z_]+: /, "")}`;
      }
      if (Object.keys(notes).length) return { ok: true, reason: "item_not_allowed", methods: [], notes };
      const d = await allowedMethods(ctx, { methods: r.usable.map(scRuleKey), amountFen: args.amountFen, email: args.email, deviceCode: args.deviceCode, collector: `agent:${agentId}` });
      const allowed = r.usable.filter((m) => d.allowed.includes(scRuleKey(m)));
      return { ok: true, reason: "ok", methods: allowed.map((m) => ({ method: m, label: SC_METHOD_LABEL[m] })), notes };
    },
  }),

  scOrderPayInfo: defineAction({
    request: z.object({ orderId: z.string().min(1).max(80), email: z.string(), lookupPassword: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), selfCollect: z.boolean(), method: z.string(), paymentMethod: z.string(), label: z.string(), payeeName: z.string(), imageUrl: z.string(), amountYuan: z.string(), waiting: z.boolean(), payerNote: z.string(), storeName: z.string() }),
    async handler(ctx, args) {
      const blank = { selfCollect: false, method: "", paymentMethod: "", label: "", payeeName: "", imageUrl: "", amountYuan: "", waiting: false, payerNote: "", storeName: "" };
      const o = await customerOrder(ctx, args.orderId, args.email, args.lookupPassword);
      if (!o) return { ok: false, reason: "order_not_found", ...blank };
      const row = scOrder(ctx, o.id);
      if (!row) return { ok: true, reason: "not_self_collect", ...blank };
      const lead = o.cartId ? (sq(ctx).query("SELECT lead_order_id AS l, payable_yuan AS p FROM carts WHERE id = ?").get(o.cartId) as { l: string; p: number } | null) : null;
      const amount = lead ? Number(lead.p) : Number(o.payableYuan);
      const a = agentLite(ctx, row.agent_id);
      const qr = isQrMethodKey(o.paymentMethod) ? activeQr(ctx, row.agent_id, row.method as "qr_alipay" | "qr_wechat") : null;
      return {
        ok: true, reason: "ok", selfCollect: true, method: row.method, paymentMethod: o.paymentMethod, label: isScMethod(row.method) ? SC_METHOD_LABEL[row.method] : row.method,
        payeeName: qr?.payee_name ?? "", imageUrl: qr?.image_url ?? "", amountYuan: amount.toFixed(2),
        waiting: o.status === "已提交" && o.paymentStatus === MANUAL_WAIT, payerNote: scOrder(ctx, lead?.l ?? o.id)?.payer_note ?? row.payer_note, storeName: a?.name ?? "",
      };
    },
  }),

  scSubmitPayerNote: defineAction({
    request: z.object({ orderId: z.string().min(1).max(80), email: z.string(), lookupPassword: z.string(), note: z.string().min(1).max(100) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const o = await customerOrder(ctx, args.orderId, args.email, args.lookupPassword);
      if (!o || !scOrder(ctx, o.id)) return { ok: false, reason: "order_not_found" };
      if (o.paymentStatus !== MANUAL_WAIT) return { ok: false, reason: "not_waiting" };
      sq(ctx).query("UPDATE agent_sc_orders SET payer_note = ?, updated_at = ? WHERE order_id = ?").run(args.note.trim().slice(0, 100), now(), o.id);
      return { ok: true, reason: "saved" };
    },
  }),

  scFileComplaint: defineAction({
    request: z.object({ orderId: z.string().min(1).max(80), email: z.string(), lookupPassword: z.string(), reason: z.string().min(4).max(1000) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.string() }),
    async handler(ctx, args) {
      const o = await customerOrder(ctx, args.orderId, args.email, args.lookupPassword);
      if (!o) return { ok: false, reason: "order_not_found", id: "" };
      return fileComplaint(ctx, o.id, o.email, args.reason);
    },
  }),

  adminScOverview: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), on: z.boolean(),
      agents: z.array(z.object({ agentId: z.number(), name: z.string(), refCode: z.string(), domain: z.string(), enabled: z.boolean(), methods: z.array(z.string()), frozen: z.boolean(), frozenReason: z.string(), manualPaused: z.boolean(), manualPausedReason: z.string(), availableFen: z.number(), frozenFen: z.number(), depositFen: z.number(), depositRequiredFen: z.number(), limits: limitsShape, usable: z.array(z.string()), why: z.string(), waiting: z.number(), unfunded: z.number(), openComplaints: z.number(), usdtOnlyThresholdFen: z.number().nullable(), notes: z.string() })),
      pendingChanges: z.array(changeShape.extend({ ownerId: z.string() })),
    }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "dashboard:read", "adminScOverview");
      if (!auth.ok) return { ok: false, reason: auth.reason, on: false, agents: [], pendingChanges: [] };
      const agents = sq(ctx).query("SELECT a.id, a.name, a.ref_code, a.custom_domain FROM agents a WHERE a.status = 'approved' ORDER BY a.id").all() as { id: number; name: string; ref_code: string; custom_domain: string }[];
      const out = [];
      for (const a of agents) {
        const p = profileOf(ctx, a.id);
        const r = await readiness(ctx, a.id);
        out.push({
          agentId: a.id, name: a.name, refCode: a.ref_code, domain: a.custom_domain, enabled: (p?.enabled ?? 0) === 1, methods: profileMethods(p), frozen: (p?.frozen ?? 0) === 1, frozenReason: p?.frozen_reason ?? "",
          manualPaused: (p?.manual_paused ?? 0) === 1, manualPausedReason: p?.manual_paused_reason ?? "", availableFen: r.availableFen, frozenFen: r.frozenFen, depositFen: r.depositHeldFen, depositRequiredFen: r.depositRequiredFen,
          limits: limitsOf(ctx, a.id), usable: r.usable, why: r.why,
          waiting: (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_sc_orders s JOIN orders o ON o.id = s.order_id WHERE s.agent_id = ? AND o.status = '已提交' AND o.payment_status = ? AND o.voided = 0").get(a.id, MANUAL_WAIT) as { n: number }).n,
          unfunded: (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_sc_orders WHERE agent_id = ? AND state = 'unfunded'").get(a.id) as { n: number }).n,
          openComplaints: (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_sc_complaints WHERE agent_id = ? AND status IN ('open','escalated','agent_handled')").get(a.id) as { n: number }).n,
          usdtOnlyThresholdFen: p?.usdt_only_threshold_fen ?? null, notes: p?.notes ?? "",
        });
      }
      const changes = pendingChanges(ctx).filter((c) => c.owner_kind === "agent" && (c.kind === "agent_sc_qr" || c.kind === "agent_sc_gateway" || c.kind === "usdt_address"));
      return { ok: true, reason: "ok", on: scOn(ctx), agents: out, pendingChanges: changes.map((c) => ({ id: c.id, kind: c.kind, summary: c.summary, effectiveAt: c.effective_at, ownerId: c.owner_id })) };
    },
  }),

  adminScSaveAgent: defineAction({
    request: z.object({
      apiKey: z.string().optional(), agentId: z.number().int(), enabled: z.boolean(), methods: z.array(z.enum(SC_METHODS)).max(5),
      depositRequiredYuan: z.number().min(0).max(1_000_000).nullable().default(null), usdtOnlyThresholdYuan: z.number().min(0).max(1_000_000).nullable().default(null),
      limitOrdersDay: z.number().int().min(0).max(10000).nullable().default(null), limitYuanDay: z.number().min(0).max(10_000_000).nullable().default(null), limitQtySpecDay: z.number().int().min(0).max(10000).nullable().default(null),
      tier: z.number().int().min(0).max(10).optional(), notes: z.string().max(500).default(""),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScSaveAgent", `agent:${args.agentId}`, true);
      if (!auth.ok) return auth;
      const a = agentLite(ctx, args.agentId);
      if (!a || a.status !== "approved") return { ok: false, reason: "not_found: 没有这个合作伙伴" };
      const before = ensureProfile(ctx, args.agentId);
      sq(ctx).query(`UPDATE agent_sc_profiles SET enabled = ?, methods = ?, deposit_required_fen = ?, usdt_only_threshold_fen = ?, limit_orders_day = ?, limit_fen_day = ?, limit_qty_spec_day = ?, tier = ?, notes = ?, updated_at = ? WHERE agent_id = ?`).run(
        args.enabled ? 1 : 0, [...new Set(args.methods)].join(","), args.depositRequiredYuan == null ? null : fenOf(args.depositRequiredYuan), args.usdtOnlyThresholdYuan == null ? null : fenOf(args.usdtOnlyThresholdYuan),
        args.limitOrdersDay, args.limitYuanDay == null ? null : fenOf(args.limitYuanDay), args.limitQtySpecDay, args.tier ?? before.tier, args.notes, now(), args.agentId);
      await audit(ctx, auth.caller.operatorType, "self_collect.agent_saved", `agent:${args.agentId}`, { enabled: args.enabled, methods: args.methods }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: { enabled: before.enabled, methods: before.methods }, after: { enabled: args.enabled ? 1 : 0, methods: args.methods.join(",") } });
      ctx.invalidateQueries();
      return { ok: true, reason: "saved" };
    },
  }),

  adminScRecordTopup: defineAction({
    request: z.object({ apiKey: z.string().optional(), agentId: z.number().int(), amountYuan: z.number().positive().max(10_000_000), note: z.string().min(1).max(200), toDepositFirst: z.boolean().default(true) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), depositFen: z.number(), prepayFen: z.number() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScRecordTopup", `agent:${args.agentId}`, true);
      if (!auth.ok) return { ok: false, reason: auth.reason, depositFen: 0, prepayFen: 0 };
      if (!agentLite(ctx, args.agentId)) return { ok: false, reason: "not_found", depositFen: 0, prepayFen: 0 };
      ensureProfile(ctx, args.agentId);
      const r = recordAgentTopup(ctx, args.agentId, fenOf(args.amountYuan), { ref: randomId("TOPUP", 8), note: args.note, by: by(auth.caller), toDepositFirst: args.toDepositFirst });
      const { agentNotice } = await import("./self_collect");
      await agentNotice(ctx, args.agentId, "预存已到账", `平台记了你的充值 ¥${args.amountYuan.toFixed(2)}：保证金 ¥${yuan(r.depositFen)}，预存余额 ¥${yuan(r.prepayFen)}。`);
      ctx.invalidateQueries();
      return { ok: true, reason: "recorded", ...r };
    },
  }),

  adminScAdjust: defineAction({
    request: z.object({ apiKey: z.string().optional(), agentId: z.number().int(), account: z.enum(["prepay", "deposit"]), amountYuan: z.number().min(-10_000_000).max(10_000_000), note: z.string().min(1).max(200) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScAdjust", `agent:${args.agentId}`, true);
      if (!auth.ok) return auth;
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有所有者可以调整合作伙伴余额" };
      const fen = fenOf(args.amountYuan);
      if (fen === 0) return { ok: false, reason: "amount_invalid" };
      const who = by(auth.caller);
      let r: { ok: boolean; reason: string };
      if (args.account === "prepay") r = fen > 0 ? balanceMove(ctx, PREPAY_ACCOUNT(args.agentId), "credit", { cnyFen: fen }, { note: `调整：${args.note}`, by: who }) : balanceMove(ctx, PREPAY_ACCOUNT(args.agentId), "debit", { cnyFen: -fen }, { note: `提现/调整：${args.note}`, by: who });
      else if (fen > 0) r = recordAgentTopup(ctx, args.agentId, fen, { ref: randomId("ADJ", 8), note: args.note, by: who }) && { ok: true, reason: "ok" };
      else r = depositRefund(ctx, args.agentId, -fen, { note: `退保证金：${args.note}`, by: who });
      if (r.ok) await audit(ctx, auth.caller.operatorType, "self_collect.balance_adjusted", `agent:${args.agentId}`, { account: args.account, fen, note: args.note }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: "adjusted" } : r;
    },
  }),

  adminScFreeze: defineAction({
    request: z.object({ apiKey: z.string().optional(), agentId: z.number().int(), reason: z.string().min(2).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScFreeze", `agent:${args.agentId}`);
      if (!auth.ok) return auth;
      if (!agentLite(ctx, args.agentId)) return { ok: false, reason: "not_found" };
      await freezeAgent(ctx, args.agentId, args.reason, by(auth.caller));
      ctx.invalidateQueries();
      return { ok: true, reason: "frozen" };
    },
  }),

  adminScUnfreeze: defineAction({
    request: z.object({ apiKey: z.string().optional(), agentId: z.number().int() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScUnfreeze", `agent:${args.agentId}`, true);
      if (!auth.ok) return auth;
      const ok = unfreezeAgent(ctx, args.agentId, by(auth.caller));
      ctx.invalidateQueries();
      return ok ? { ok: true, reason: "unfrozen" } : { ok: false, reason: "not_found" };
    },
  }),

  // 收入报表：自收款单分开列；「实际收到」只算扣到的平台应得
  adminScOrders: defineAction({
    request: z.object({ apiKey: z.string().optional(), agentId: z.number().int().optional(), state: z.string().max(20).optional(), limit: z.number().int().min(1).max(1000).default(200) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), orders: z.array(scOrderShape), totals: z.object({ payableFen: z.number(), receivedFen: z.number(), frozenFen: z.number(), agentShareFen: z.number() }) }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:read", "adminScOrders");
      const zero = { payableFen: 0, receivedFen: 0, frozenFen: 0, agentShareFen: 0 };
      if (!auth.ok) return { ok: false, reason: auth.reason, orders: [], totals: zero };
      const where: string[] = [], params: (string | number)[] = [];
      if (args.agentId) { where.push("s.agent_id = ?"); params.push(args.agentId); }
      if (args.state) { where.push("s.state = ?"); params.push(args.state); }
      const rows = sq(ctx).query(`${ORDER_SQL}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY s.created_at DESC LIMIT ?`).all(...params, args.limit) as OrderJoin[];
      const t = sq(ctx).query(`SELECT COALESCE(SUM(CASE WHEN state IN ('deducted','clawed') THEN payable_fen END),0) AS p, COALESCE(SUM(CASE WHEN state IN ('deducted','clawed') THEN platform_share_fen END),0) AS r,
        COALESCE(SUM(CASE WHEN state = 'frozen' THEN platform_share_fen END),0) AS f, COALESCE(SUM(CASE WHEN state IN ('deducted','clawed') THEN agent_share_fen END),0) AS g FROM agent_sc_orders s${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`).get(...params) as { p: number; r: number; f: number; g: number };
      return { ok: true, reason: "ok", orders: rows.map(orderOut), totals: { payableFen: Number(t.p), receivedFen: Number(t.r), frozenFen: Number(t.f), agentShareFen: Number(t.g) } };
    },
  }),

  adminScConfirmManual: defineAction({
    request: z.object({ apiKey: z.string().optional(), orderId: z.string().min(1).max(80), note: z.string().max(200).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), delivered: z.boolean() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:confirm_paid", "adminScConfirmManual", args.orderId, true);
      if (!auth.ok) return { ok: false, reason: auth.reason, delivered: false };
      const r = await confirmManual(ctx, { orderId: args.orderId, by: "owner", note: args.note, who: by(auth.caller) });
      ctx.invalidateQueries();
      return { ok: r.ok, reason: r.reason, delivered: !!r.delivered };
    },
  }),

  // an order whose money came but whose platform share could not be deducted: deduct now (after a top-up),
  // or release it anyway (the share is then taken back from payables → deposit → debt)
  adminScRetryFunding: defineAction({
    request: z.object({ apiKey: z.string().optional(), orderId: z.string().min(1).max(80), mode: z.enum(["deduct", "release"]).default("deduct") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), delivered: z.boolean() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:confirm_paid", "adminScRetryFunding", args.orderId, true);
      if (!auth.ok) return { ok: false, reason: auth.reason, delivered: false };
      const row = scOrder(ctx, args.orderId);
      if (!row || row.state !== "unfunded") return { ok: false, reason: "not_unfunded: 这单不在「扣不到平台应得」状态", delivered: false };
      if (args.mode === "deduct") {
        const r = retryFunding(ctx, args.orderId, by(auth.caller));
        if (!r.ok) return { ok: false, reason: r.reason, delivered: false };
      } else {
        const { releaseHolds } = await import("../core/holds");
        releaseHolds(ctx, { kind: "order", id: args.orderId }, { sources: ["manual"], by: "owner", who: by(auth.caller), note: "合作伙伴自收款：站长放行，平台应得从应付 / 保证金扣回" });
        await audit(ctx, auth.caller.operatorType, "self_collect.unfunded_released", args.orderId, { fen: row.platform_share_fen }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      }
      // the hold is gone: deliver now through the one gate
      const A = await import("../actions");
      const o = (await ctx.db<typeof schema>().select().from(schema.orders).where(eq(schema.orders.id, args.orderId)))[0];
      const d = o && o.status === "已支付" ? await A.deliverPaid(ctx, o, o, o.paidSource ?? "self_collect") : null;
      ctx.invalidateQueries();
      return { ok: true, reason: args.mode === "deduct" ? "deducted" : "released", delivered: !!(d && d.ok && d.delivered) };
    },
  }),

  adminScReturnShare: defineAction({
    request: z.object({ apiKey: z.string().optional(), orderId: z.string().min(1).max(80), note: z.string().min(2).max(200) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:refund", "adminScReturnShare", args.orderId, true);
      if (!auth.ok) return auth;
      const r = returnShare(ctx, args.orderId, by(auth.caller), args.note);
      ctx.invalidateQueries();
      return r;
    },
  }),

  adminScComplaints: defineAction({
    request: z.object({ apiKey: z.string().optional(), status: z.enum(["open", "all"]).default("open") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), complaints: z.array(complaintShape.extend({ depositFen: z.number(), agentName: z.string() })) }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:read", "adminScComplaints");
      if (!auth.ok) return { ok: false, reason: auth.reason, complaints: [] };
      const rows = (args.status === "open"
        ? sq(ctx).query("SELECT c.*, a.name AS agent_name FROM agent_sc_complaints c LEFT JOIN agents a ON a.id = c.agent_id WHERE c.status IN ('open','escalated','agent_handled') ORDER BY c.due_at").all()
        : sq(ctx).query("SELECT c.*, a.name AS agent_name FROM agent_sc_complaints c LEFT JOIN agents a ON a.id = c.agent_id ORDER BY c.created_at DESC LIMIT 300").all()) as (Parameters<typeof complaintOut>[0] & { agent_name: string | null })[];
      return { ok: true, reason: "ok", complaints: rows.map((r) => ({ ...complaintOut(r), depositFen: depositHeldFen(ctx, r.agent_id), agentName: r.agent_name ?? "" })) };
    },
  }),

  adminScCompensate: defineAction({
    request: z.object({ apiKey: z.string().optional(), complaintId: z.string().min(1).max(40), amountYuan: z.number().positive().max(1_000_000), note: z.string().min(2).max(500) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "orders:refund", "adminScCompensate", args.complaintId, true);
      if (!auth.ok) return auth;
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有所有者可以从保证金赔付" };
      const r = await compensate(ctx, args.complaintId, fenOf(args.amountYuan), args.note, by(auth.caller));
      ctx.invalidateQueries();
      return r;
    },
  }),

  adminScCloseComplaint: defineAction({
    request: z.object({ apiKey: z.string().optional(), complaintId: z.string().min(1).max(40), note: z.string().min(2).max(500) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScCloseComplaint", args.complaintId);
      if (!auth.ok) return auth;
      const r = rejectComplaint(ctx, args.complaintId, args.note, by(auth.caller));
      ctx.invalidateQueries();
      return r;
    },
  }),

  // 官方支付宝 / 虎皮椒 / ZPay 实例的「归属合作伙伴」（0 = 平台）
  adminScSetInstanceOwner: defineAction({
    request: z.object({ apiKey: z.string().optional(), instanceKey: z.string().min(1).max(80), agentId: z.number().int().min(0) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScSetInstanceOwner", `instance:${args.instanceKey}`, true);
      if (!auth.ok) return auth;
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有所有者可以改收款账号的归属" };
      const row = sq(ctx).query("SELECT key, type, owner_agent_id FROM api_instances WHERE key = ?").get(args.instanceKey) as { key: string; type: string; owner_agent_id: number } | null;
      if (!row || !["alipay_wap", "xunhu", "zpay"].includes(row.type)) return { ok: false, reason: "not_found: 只能给支付宝 / 虎皮椒 / ZPay 实例设置归属" };
      if (args.agentId > 0 && !agentLite(ctx, args.agentId)) return { ok: false, reason: "agent_not_found" };
      const current = (sq(ctx).query("SELECT value FROM settings WHERE key = 'alipay_current_instance'").get() as { value: string } | null)?.value ?? "";
      if (args.agentId > 0 && current.trim() === row.key) return { ok: false, reason: "platform_current: 这是平台当前的支付宝收款账号，先在「支付宝账号」切到别的账号" };
      const open = (sq(ctx).query("SELECT COUNT(*) AS n FROM orders WHERE payment_instance_key = ? AND status IN ('待支付','已提交') AND voided = 0").get(row.key) as { n: number }).n;
      if (open > 0) return { ok: false, reason: `open_orders: 还有 ${open} 笔没付完的订单用着这个账号，等它们付完或取消再改` };
      sq(ctx).query("UPDATE api_instances SET owner_agent_id = ? WHERE key = ?").run(args.agentId, row.key);
      await audit(ctx, auth.caller.operatorType, "self_collect.instance_owner_set", `instance:${row.key}`, { from: row.owner_agent_id, to: args.agentId }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "saved" };
    },
  }),

  // 「马上处理一次」: the same work as the jobs tick (timeouts, overdue complaints, tiers)
  adminScTick: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), cancelled: z.number(), escalated: z.number(), upgraded: z.number() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScTick");
      if (!auth.ok) return { ok: false, reason: auth.reason, cancelled: 0, escalated: 0, upgraded: 0 };
      if (!scOn(ctx)) return { ok: true, reason: "off", cancelled: 0, escalated: 0, upgraded: 0 };
      const { selfCollectTick } = await import("./self_collect");
      const r = await selfCollectTick(ctx);
      ctx.invalidateQueries();
      return { ok: true, reason: "ok", ...r };
    },
  }),

  adminScSaveReceiving: defineAction({
    request: z.object({
      apiKey: z.string().optional(), agentId: z.number().int(), kind: z.enum(["qr_alipay", "qr_wechat", "usdt", "gateway"]),
      payeeName: z.string().max(60).default(""), mime: z.enum(["image/png", "image/jpeg", "image/webp"]).optional(), dataBase64: z.string().max(2900000).default(""),
      usdtAction: z.enum(["add", "replace", "retire"]).default("add"), chains: z.array(z.string()).max(4).default([]), address: z.string().max(60).default(""), replaceAddress: z.string().max(60).optional(),
      gateway: gatewayInput.optional(),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.string(), effectiveAt: z.number() }),
    async handler(ctx, args) {
      const auth = await adminCaller(ctx, args.apiKey, "settings:write", "adminScSaveReceiving", `agent:${args.agentId}`, true);
      if (!auth.ok) return { ok: false, reason: auth.reason, id: "", effectiveAt: 0 };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only", id: "", effectiveAt: 0 };
      const a = agentLite(ctx, args.agentId);
      if (!a) return { ok: false, reason: "not_found", id: "", effectiveAt: 0 };
      const who = `owner:${by(auth.caller)}`;
      let r: { ok: true; id: string; effectiveAt: number } | { ok: false; reason: string };
      if (args.kind === "qr_alipay" || args.kind === "qr_wechat") {
        if (!args.mime || !args.dataBase64) return { ok: false, reason: "image_required", id: "", effectiveAt: 0 };
        r = await requestQr(ctx, args.agentId, { kind: args.kind, payeeName: args.payeeName, mime: args.mime, dataBase64: args.dataBase64, requestedBy: who });
      } else if (args.kind === "usdt") {
        if (!args.chains.length || !args.chains.every((c) => ["bsc", "plasma", "polygon", "arbitrum"].includes(c))) return { ok: false, reason: "bad_chain", id: "", effectiveAt: 0 };
        r = await requestAddressChange(ctx, { owner: `agent:${args.agentId}`, chains: args.chains as ChainKey[], address: args.address, action: args.usdtAction, replaceAddress: args.replaceAddress }, { requestedBy: who, totpVerified: true, notify: [a.email, ownerNotify(ctx)] });
      } else {
        if (!args.gateway) return { ok: false, reason: "gateway_required", id: "", effectiveAt: 0 };
        r = await requestGateway(ctx, args.agentId, args.gateway, who);
      }
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: "requested", id: r.id, effectiveAt: r.effectiveAt } : { ok: false, reason: r.reason, id: "", effectiveAt: 0 };
    },
  }),
};

void (null as unknown as ScMethod);
