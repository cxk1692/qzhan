import { PayConnectActions, connections } from "./pay_connect";
// 收款卡片（后台重整第 5 步，2026-11-02；交接清单 admin-rework/交接清单.md 第 5 步）。
// 「收款」页每种收款方式一张卡片：收款码（支付宝 / 微信）、支付宝自动到账（BBpay）、USDT、官方支付宝、微信支付（虎皮椒）。
// 一张卡 = 收款方式库里这一类的第一条（按排序，和前台付款页取收款码的顺序一样）。打开卡片 = 这条收款方式启用，并挂到所有商品上
// （还在用旧的「每个规格单独的收款选项」的商品不动，免得它们原来的收款方式消失）；关掉 = 停用，前台所有商品都不再显示它，
// 已经下单没付的照旧按原规则处理。BBpay 的钥匙和签名密钥直接填在卡片里（只写不读），后台自动建 / 改对应的接口，店主看不到「接口」。
// 服务端的套餐判断不变：BBpay 2027-01-18 停服，2027-01-11 起每个套餐都关，官方支付宝要专业版，轻量版只能收款码 + USDT（core/plan.ts）。
// 微信支付（虎皮椒）: 功能挂件 pay_xunhu。AppID 和 AppSecret 填在卡片里（只写不读），后台自动建 / 改
// 一个 xunhu 接口；保存后试查一笔不存在的单，虎皮椒认了这对钥匙才算测试通过。店里在卖的、看着像虎皮椒不许卖的商品，卡片上点名标红。虎皮椒自己的协议不许卖游戏卡密、虚拟发卡（第 4.10.9、4.10.14 条），
// 违规冻结、余额不退，所以打开前店主要先勾「我读过虎皮椒的协议，我卖的东西不在它禁止的范围里」（记在接口的 config 里：risk_ok_at）。
// Stripe: 功能挂件 pay_stripe. The owner's own Stripe account: a live restricted key on the card (write-only), 测试连接 reads the
// account and makes the webhook to this shop; the same kind of risk tick (Stripe prohibits reselling AI subscriptions and 代充) and red list.
import { audit, checkScope, currentAlipay, tellOwnerPaymentChanged } from "../actions";
import { now, sq } from "../core/db";
import { featureAllowed, featureLockedText, SELF_HOSTED_OFF } from "../core/plan";
import { isSelfHosted } from "../core/hosted";
import { payIpCheckOn } from "../core/pay_ip";
import { configSecret, sealSecret } from "../plugins/secrets";
import { defineAction, z, type Ctx } from "../space-sdk";
import { STRIPE_SHOP_KEY_RE } from "../plugins/adapters/stripe_shop";
import { stripeBlockedList } from "../core/stripe_rules";

export const PAY_CARD_KINDS = ["qr_alipay", "qr_wechat", "bbpay", "usdt", "alipay_official", "xunhu", "stripe"] as const;
export type PayCardKind = (typeof PAY_CARD_KINDS)[number];

const CARD: Record<PayCardKind, { methodKey: string; name: string; feature?: string }> = {
  qr_alipay: { methodKey: "alipay", name: "支付宝收款码", feature: "pay_qr_alipay" },
  qr_wechat: { methodKey: "wechat", name: "微信收款码", feature: "pay_qr_wechat" },
  bbpay: { methodKey: "bbpay", name: "支付宝（自动确认）", feature: "bbpay" },
  usdt: { methodKey: "usdt", name: "USDT", feature: "pay_usdt" },
  alipay_official: { methodKey: "alipay_wap", name: "支付宝（官方）", feature: "alipay_official" },
  xunhu: { methodKey: "xunhu", name: "微信支付（虎皮椒）", feature: "pay_xunhu" },
  stripe: { methodKey: "stripe", name: "银行卡、Apple Pay（Stripe）", feature: "pay_stripe" },
};
/** the cards whose account is an api_instances row the card makes and keeps (keys write-only) */
const GATEWAY_CARD: Partial<Record<PayCardKind, { type: string; name: string; code: string }>> = {
  bbpay: { type: "bbpay", name: "BBpay收款", code: "bbpay" },
  xunhu: { type: "xunhu", name: "虎皮椒收款", code: "xunhu" },
  stripe: { type: "stripe_shop", name: "Stripe收款", code: "stripe" },
};
/** 虎皮椒 has no key format of its own that we know of: letters, digits, - and _, no spaces */
const XUNHU_ID = /^[A-Za-z0-9_-]{4,64}$/;
const XUNHU_SECRET = /^[A-Za-z0-9_-]{8,128}$/;
/** the risk notice the owner ticks before the 虎皮椒 card opens (the card shows these words; the 操作记录 keeps the version ticked).
 *  From 虎皮椒's own agreement (admin.xunhupay.com/xieyi.html) and notices (xunhupay.com/blog.html), read 2026-11-14. */
export const XUNHU_RISK_VERSION = "2026-11-14";
export const XUNHU_RISK_NOTICE = [
  "虎皮椒是第三方收款服务，你和虎皮椒签约、按它的规矩收款。虎皮椒说它不碰资金，钱进你自己的微信支付商户号，Q站 不经手。",
  "虎皮椒的协议不许卖：游戏充值和游戏卡密（第 4.10.9 条）、虚拟发卡和代刷（第 4.10.14 条）、国外虚拟信用卡（第 4.10.8 条）、VPN 和翻墙工具（第 4.10.10 条），以及微信、支付宝和法律禁止的东西；虚拟商品和虚拟会员它也可以随时处理，有效期不能超过一年（第 3.12 条）。",
  "卖了它不许卖的东西，或者顾客投诉没处理好，虎皮椒会冻结收款，余额不退。签约时要如实填写你卖什么，不要隐瞒。",
  "微信跳转付款虎皮椒暂停了，顾客在手机上要截图付款码，再用微信扫一扫付款；电脑上直接扫码。",
  "第一次用先自己下一笔小单付一次，确认能到账、能自动发货。",
];
/**
 * ticking. A warning only; it stops nothing. Matched on the product's, its brand's and its category's names, and 卡密 delivery (= 虚拟发卡). */
const XUNHU_RISK_RULES: { why: string; re?: RegExp; pool?: true }[] = [
  { why: "游戏充值、游戏卡密", re: /游戏|点卡|手游|网游|steam|王者|原神|pubg|吃鸡|xbox|playstation|psn|任天堂|switch/i },
  { why: "虚拟卡、信用卡", re: /虚拟卡|信用卡|开卡|visa|master\s*card|万事达/i },
  { why: "VPN、翻墙", re: /vpn|翻墙|梯子|科学上网|加速器|机场节点/i },
  { why: "卡密自动发货（虎皮椒协议里的「虚拟发卡」）", pool: true },
];
export const xunhuRiskHits = (ctx: Ctx) => riskHits(ctx, XUNHU_RISK_RULES);
/** Stripe (2026-11-27): what stripe.com/restricted-businesses (2026-09-22 版, read 2026-11-27) prohibits or restricts, as the card names it */
export const STRIPE_RISK_VERSION = "2026-11-27";
export const STRIPE_RISK_NOTICE = [
  "Stripe 是境外的收款公司。你用自己的 Stripe 账号收款，钱进你自己的 Stripe 余额，再提到你自己的银行账户；Q站 不经手，也不是你在 Stripe 的平台方，你和 Stripe 直接签约。",
  "Stripe 的规定（stripe.com/restricted-businesses，2026-09-22 版）禁止：未经授权转卖品牌商品或服务（比如 ChatGPT、Claude 这类 AI 会员的账号和代充）、没有增值的转卖、卖流量和互动（刷粉、刷赞）、未经授权卖软件和授权内容。",
  "游戏币和游戏道具、礼品卡和充值卡、别家发行的储值和点数、预付卡，Stripe 要先审批，没批就卖也算违规。",
  "卖了 Stripe 不许卖的东西，Stripe 会关掉账号，余额可能被冻结很久，用来赔拒付和退款。注册时如实写你是谁、卖什么，和店里真实卖的一致；不要借别人的身份，不要用假地址，不要首页一套内页一套。",
  "银行卡付款可以拒付：顾客找发卡银行要回钱，Stripe 先扣回货款，再收一笔争议费（美国 $15、香港 HK$85、英国 £20）。要在期限内到 Stripe 后台交证据；虚拟商品拒付多的账号最容易被关。",
  "第一次用先自己下一笔小单付一次，确认能付、能自动发货。",
];
export const stripeRiskHits = (ctx: Ctx) => stripeBlockedList(ctx);
function riskHits(ctx: Ctx, rules: { why: string; re?: RegExp; pool?: true }[]): { total: number; items: { name: string; why: string }[] } {
  const rows = sq(ctx).query(`SELECT s.name spec, b.name brand, COALESCE(c.name, '') cat, s.inventory_mode mode FROM specs s JOIN brands b ON b.id = s.brand_id
    LEFT JOIN categories c ON c.id = b.category_id WHERE s.is_sellable = 1 AND COALESCE(s.is_sourced, 0) = 0 ORDER BY s.id`).all() as { spec: string; brand: string; cat: string; mode: string }[];
  const items: { name: string; why: string }[] = [];
  for (const r of rows) {
    const text = `${r.cat} ${r.brand} ${r.spec}`;
    const hit = rules.filter((x) => (x.re ? x.re.test(text) : x.pool && r.mode === "pool")).map((x) => x.why);
    if (hit.length) items.push({ name: r.brand && !r.spec.includes(r.brand) ? `${r.brand} · ${r.spec}` : r.spec, why: hit.join("；") });
  }
  return { total: items.length, items: items.slice(0, 12) };
}
const LOCKED_OTHER = "plan_locked: 这种收款方式还没有对本店开放";
const LOCKED: Record<string, string> = {
  bbpay: "plan_locked: BBpay 2027 年 1 月 18 日停止服务，本店不再用它收款，请换一种收款方式",
  alipay_official: "plan_locked: 官方支付宝从专业版起可用",
};

/** the words a locked card answers with */
const lockedFor = (ctx: Ctx, kind: PayCardKind) => (kind === "xunhu" || kind === "stripe" ? `plan_locked: ${featureLockedText(ctx, kind === "xunhu" ? "pay_xunhu" : "pay_stripe")}` : LOCKED[kind] ?? LOCKED_OTHER);

type MethodRow = { id: number; name: string; method_key: string; config_json: string; bound_instance_key: string; is_active: number; sort_order: number };
type InstRow = { id: number; key: string; name: string; type: string; enabled: number; mode: string; config_json: string; base_url: string; test_status: string; last_test_ok: number | null; last_test_at: number | null };

const parse = (s: string | null | undefined): Record<string, any> => { try { const v = JSON.parse(s || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
const setting = (ctx: Ctx, key: string) => ((sq(ctx).query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null)?.value ?? "");

/** the card's method: the first of its kind, as the shop's payment page picks a 收款码 */
function cardMethod(ctx: Ctx, kind: PayCardKind): MethodRow | null {
  const key = CARD[kind].methodKey;
  if (!key) return null;
  return sq(ctx).query("SELECT id, name, method_key, config_json, bound_instance_key, is_active, sort_order FROM payment_methods WHERE method_key = ? ORDER BY sort_order, id LIMIT 1").get(key) as MethodRow | null;
}

/** the shop's own account for a gateway card (BBpay, 虎皮椒): the one the card's method uses, else the first one that is not an agent's */
function gatewayInstance(ctx: Ctx, kind: "bbpay" | "xunhu" | "stripe"): InstRow | null {
  const cols = "id, key, name, type, enabled, mode, config_json, base_url, test_status, last_test_ok, last_test_at";
  const type = GATEWAY_CARD[kind]!.type;
  const bound = cardMethod(ctx, kind)?.bound_instance_key ?? "";
  const byKey = bound ? (sq(ctx).query(`SELECT ${cols} FROM api_instances WHERE key = ? AND type = ? AND COALESCE(owner_agent_id, 0) = 0`).get(bound, type) as InstRow | null) : null;
  return byKey ?? (sq(ctx).query(`SELECT ${cols} FROM api_instances WHERE type = ? AND COALESCE(owner_agent_id, 0) = 0 ORDER BY id LIMIT 1`).get(type) as InstRow | null);
}
const bbpayInstance = (ctx: Ctx) => gatewayInstance(ctx, "bbpay");
const xunhuInstance = (ctx: Ctx) => gatewayInstance(ctx, "xunhu");
const isGateway = (k: PayCardKind): k is "bbpay" | "xunhu" | "stripe" => k === "bbpay" || k === "xunhu" || k === "stripe";
const testedOk = (inst: InstRow | null) => !!inst && (inst.last_test_ok === 1 || inst.test_status === "passed");

/** the USDT addresses the payment page offers (the method's networks, else its one address, else the old setting) */
function usdtAddresses(ctx: Ctx, m: MethodRow | null): { network: string; address: string }[] {
  const cfg = parse(m?.config_json);
  const nets = cfg.networks as Record<string, { address?: unknown; label?: unknown }> | undefined;
  const out = Object.entries(nets ?? {}).map(([k, n]) => ({ network: String(n?.label ?? k), address: String(n?.address ?? "").trim() })).filter((n) => n.address);
  const single = String(cfg.address ?? "").trim() || setting(ctx, "usdt_address");
  // the USDT engine's own addresses (「USDT 收款」 page, usdt_addresses) count too, on chains switched on: the checkout shows those (usdtPayTo in actions.ts)
  const engine = (sq(ctx).query("SELECT a.chain, a.address FROM usdt_addresses a JOIN usdt_chains c ON c.chain = a.chain WHERE a.owner = 'platform' AND a.status = 'active' AND c.enabled = 1 ORDER BY a.chain, a.sort, a.id").all() as { chain: string; address: string }[]).map((r) => ({ network: r.chain, address: r.address }));
  const legacy = out.length ? out : single ? [{ network: String(cfg.network || setting(ctx, "usdt_network") || "USDT"), address: single }] : [];
  return [...engine, ...legacy.filter((l) => !engine.some((e) => e.address === l.address))];
}

/** the rate as the customer is charged it (a rate is stored as 0.02), shown in percent */
function feePercentOf(rate: unknown, fallback: number): number {
  const n = rate === undefined || rate === "" ? NaN : Number(rate);
  return Math.round((Number.isFinite(n) ? n : fallback) * 10000) / 100;
}

async function cardsOf(ctx: Ctx) {
  const cards = [];
  for (const kind of PAY_CARD_KINDS) {
    const def = CARD[kind];
    if (def.feature && isSelfHosted() && SELF_HOSTED_OFF.includes(def.feature)) continue; // 单店版: BBpay is not offered at all
    const m = cardMethod(ctx, kind);
    const cfg = parse(m?.config_json);
    const allowed = def.feature ? featureAllowed(ctx, def.feature) : true;
    let ready = false, missing = "", detail: Record<string, unknown> = {};
    if (kind === "qr_alipay" || kind === "qr_wechat") {
      const which = kind === "qr_alipay" ? "alipay" : "wechat";
      const qrUrl = setting(ctx, `${which}_qr_url`) || String(cfg.qrUrl ?? "");
      const receiver = setting(ctx, `${which}_receiver`) || String(cfg.receiver ?? "");
      const payUrl = which === "alipay" ? String(cfg.payUrl ?? "") : "";
      ready = !!qrUrl;
      missing = ready ? "" : "先上传收款码";
      detail = { qrUrl, receiver, payUrl };
    } else if (kind === "bbpay") {
      const inst = bbpayInstance(ctx);
      const c = parse(inst?.config_json);
      const key = inst ? configSecret(c, "api_key") : "";
      const hasSecret = !!(inst && configSecret(c, "api_secret"));
      const tested = testedOk(inst);
      ready = !!key && hasSecret && tested;
      missing = !key || !hasSecret ? "先填 BBpay 密钥和签名密钥" : tested ? "" : "先测试连接";
      detail = { feePercent: feePercentOf(parse(inst?.config_json).fee_rate, 0), instanceKey: inst?.key ?? "", hasKey: !!key, hasSecret, testKey: key.startsWith("bbp_test_"), tested, lastTestAt: inst?.last_test_at ?? null };
    } else if (kind === "usdt") {
      const list = usdtAddresses(ctx, m).map((a) => ({ network: a.network, address: a.address.length > 14 ? `${a.address.slice(0, 6)}…${a.address.slice(-6)}` : a.address }));
      ready = list.length > 0;
      missing = ready ? "" : "先在「USDT 收款」里填收款地址";
      detail = { addresses: list, autoConfirm: setting(ctx, "usdt_engine_enabled") === "1", autoAllowed: featureAllowed(ctx, "usdt_auto"), rate: setting(ctx, "global_usdt_rate") || "7" };
    } else if (kind === "alipay_official") {
      ready = !!(await currentAlipay(ctx));
      detail = { feePercent: feePercentOf(setting(ctx, "alipay_wap_fee_rate"), 0.02) };
      missing = ready ? "" : "先在下面添加支付宝账号，并通过自检";
    } else if (kind === "xunhu") {
      const inst = xunhuInstance(ctx);
      const c = parse(inst?.config_json);
      const hasKey = !!(inst && configSecret(c, "api_key")), hasSecret = !!(inst && configSecret(c, "api_secret"));
      const tested = testedOk(inst), riskOk = Number(c.risk_ok_at) > 0;
      ready = hasKey && hasSecret && tested && riskOk;
      missing = !hasKey || !hasSecret ? "先填虎皮椒的 AppID 和 AppSecret" : !tested ? "先测试连接" : riskOk ? "" : "先读风险说明并勾选";
      // what createGatewayPayment charges: the account's own rate, else the old 微信支付手续费率 setting (3% when unset)
      const own = c.fee_rate === undefined || c.fee_rate === "" ? NaN : Number(c.fee_rate);
      const fallback = Number(setting(ctx, "xunhu_fee_rate") || "0.03");
      detail = { feePercent: feePercentOf(Number.isFinite(own) && own >= 0 && own < 0.5 ? own : undefined, Number.isFinite(fallback) ? fallback : 0.03), instanceKey: inst?.key ?? "", hasKey, hasSecret, tested, lastTestAt: inst?.last_test_at ?? null, riskOk, riskNotice: XUNHU_RISK_NOTICE, ...(allowed ? { riskHits: xunhuRiskHits(ctx) } : {}) };
    }
    else if (kind === "stripe") {
      const inst = gatewayInstance(ctx, "stripe");
      const c = parse(inst?.config_json);
      const hasKey = !!(inst && configSecret(c, "api_key"));
      // 测试连接 made the webhook (its secret is the instance's secret): only then can a payment be confirmed
      const tested = testedOk(inst) && !!configSecret(c, "api_secret"), riskOk = Number(c.risk_ok_at) > 0;
      ready = hasKey && tested && riskOk;
      missing = !hasKey ? "先填 Stripe 受限密钥（rk_live_ 开头）" : !tested ? "先测试连接" : riskOk ? "" : "先读风险说明并勾选";
      const methods = Array.isArray(c.methods) ? (c.methods as unknown[]).map(String) : [];
      detail = { feePercent: feePercentOf(c.fee_rate, 0), instanceKey: inst?.key ?? "", hasKey, keyHint: String(c.key_hint ?? ""), tested, lastTestAt: inst?.last_test_at ?? null, riskOk,
        account: String(c.account_name ?? ""), country: String(c.country ?? ""), methods, riskNotice: STRIPE_RISK_NOTICE,
        tooWide: tested && Array.isArray(c.too_wide) ? (c.too_wide as unknown[]).map(String).slice(0, 6) : [], ...(allowed ? { riskHits: stripeRiskHits(ctx) } : {}) };
    }
    const locked = allowed ? "" : lockedFor(ctx, kind).replace(/^plan_locked:\s*/, "");
    cards.push({ kind, name: m?.name || def.name, methodId: m?.id ?? 0, on: !!m && m.is_active === 1, allowed, locked, ready, missing, detail });
  }
  return cards;
}

/** link a method to every product that already takes payment methods from the library (or has nothing of its own) */
function linkToAllProducts(ctx: Ctx, methodId: number): { linked: number; legacy: number } {
  const db = sq(ctx);
  const legacy = (db.query(`SELECT COUNT(*) n FROM specs s WHERE COALESCE(s.is_sourced, 0) = 0
    AND NOT EXISTS (SELECT 1 FROM spec_payment_methods l WHERE l.spec_id = s.id)
    AND EXISTS (SELECT 1 FROM payment_options o WHERE o.spec_id = s.id)`).get() as { n: number }).n;
  const r = db.query(`INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order)
    SELECT s.id, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM spec_payment_methods WHERE spec_id = s.id) FROM specs s
    WHERE COALESCE(s.is_sourced, 0) = 0
      AND NOT EXISTS (SELECT 1 FROM spec_payment_methods l WHERE l.spec_id = s.id AND l.payment_method_id = ?)
      AND (EXISTS (SELECT 1 FROM spec_payment_methods l WHERE l.spec_id = s.id) OR NOT EXISTS (SELECT 1 FROM payment_options o WHERE o.spec_id = s.id))`).run(methodId, methodId);
  return { linked: r.changes, legacy };
}

/** the Stripe card's save: the key (live only: a test key would let anyone pay with Stripe's test card), and the risk tick */
async function saveStripe(ctx: Ctx, rawKey: string, riskAccepted: boolean | undefined, caller: { operatorType: string; operatorId?: string | null }, who: { operatorType: string; operatorId?: string }) {
  const db = sq(ctx);
  const key = rawKey.trim();
  if (key && /^(sk|rk)_test_/.test(key)) return { ok: false, reason: "test_key: 这是测试密钥（_test_），收不到真钱，顾客用测试卡也能「付款」拿货，所以不能用。请在 Stripe 后台关掉「测试模式」再建一把 rk_live_ 开头的受限密钥", instanceKey: "" };
  if (key && /^pk_/.test(key)) return { ok: false, reason: "bad_key: 这是可公开密钥（pk_ 开头），要的是受限密钥（rk_live_ 开头）", instanceKey: "" };
  if (key && !STRIPE_SHOP_KEY_RE.test(key)) return { ok: false, reason: "bad_key: Stripe 受限密钥以 rk_live_ 开头（标准密钥 sk_live_ 也认，但不推荐），请从 Stripe 后台「API 密钥」原样复制", instanceKey: "" };
  let inst = gatewayInstance(ctx, "stripe");
  if (!inst) {
    if (!key) return { ok: false, reason: "missing: 先填 Stripe 受限密钥（rk_live_ 开头）", instanceKey: "" };
    const taken = (n: string) => !!db.query("SELECT 1 FROM api_instances WHERE lower(name) = lower(?) UNION SELECT 1 FROM email_instances WHERE lower(name) = lower(?)").get(n, n);
    const keyTaken = (k: string) => !!db.query("SELECT 1 FROM api_instances WHERE key = ?").get(k);
    let name = "Stripe收款", n = 2; while (taken(name)) name = `Stripe收款 ${n++}`;
    let code = "stripe", c = 2; while (keyTaken(code)) code = `stripe-${c++}`;
    db.query("INSERT INTO api_instances (key, name, type, enabled, env_ref, config_json, mode, capabilities_json, test_status, base_url, auth_type, timeout_sec, retry_count, notes, status) VALUES (?, ?, 'stripe_shop', 0, '', ?, 'live', '{}', 'untested', '', 'none', 20, 0, '收款页「银行卡、Apple Pay（Stripe）」卡片建的', 'draft')")
      .run(code, name, JSON.stringify({ fee_rate: 0 }));
    inst = gatewayInstance(ctx, "stripe")!;
    await audit(ctx, caller.operatorType, "instance.created", `instance:${code}`, { name, type: "stripe_shop", from: "pay_card" }, who);
  }
  let cfg = parse(inst.config_json);
  if (riskAccepted !== undefined) {
    if (riskAccepted) { cfg.risk_ok_at = now(); cfg.risk_ok_by = caller.operatorId ?? caller.operatorType; } else { delete cfg.risk_ok_at; delete cfg.risk_ok_by; }
    db.query("UPDATE api_instances SET config_json = ? WHERE id = ?").run(JSON.stringify(cfg), inst.id);
    await audit(ctx, caller.operatorType, riskAccepted ? "pay_card.risk_accepted" : "pay_card.risk_withdrawn", "pay_card:stripe", { instance: inst.key, notice: STRIPE_RISK_VERSION }, who);
    const m = cardMethod(ctx, "stripe");
    if (!riskAccepted && m && m.is_active === 1) {
      db.query("UPDATE payment_methods SET is_active = 0 WHERE id = ?").run(m.id);
      await audit(ctx, caller.operatorType, "pay_card.off", `payment_method:${m.id}`, { kind: "stripe", name: m.name, why: "risk_withdrawn" }, who);
    }
  }
  if (key) {
    cfg = parse((db.query("SELECT config_json FROM api_instances WHERE id = ?").get(inst.id) as { config_json: string }).config_json);
    cfg.api_key_enc = sealSecret(key); delete cfg.api_key;
    cfg.key_hint = `${key.slice(0, 8)}…${key.slice(-4)}`;
    // a new key may be another account: 测试连接 finds its methods and makes its webhook again before the card can take money
    db.query("UPDATE api_instances SET config_json = ?, mode = 'live', test_status = 'untested', last_test_ok = 0 WHERE id = ?").run(JSON.stringify(cfg), inst.id);
    await audit(ctx, caller.operatorType, "instance.updated", `instance:${inst.key}`, { keys: ["api_key"], from: "pay_card" }, who);
    await tellOwnerPaymentChanged(ctx, "「银行卡、Apple Pay（Stripe）」的 Stripe 密钥改了");
  }
  ctx.invalidateQueries();
  return { ok: true, reason: "saved", instanceKey: inst.key };
}

const kindIn = z.enum(PAY_CARD_KINDS);
/** what the owner's 收款 page calls each card (web/src/admin/PayCardsPage.tsx ABOUT titles; tests/owner-admin-easy.test.ts keeps the two the same).
 *  Not the payment method's own name: that one is the customer's (「支付宝」 for both the 收款码 and BBpay). */
export const PAY_CARD_TITLE: Record<PayCardKind, string> = {
  qr_alipay: "支付宝收款码", qr_wechat: "微信收款码", bbpay: "支付宝自动到账（BBpay）", usdt: "USDT",
  alipay_official: "官方支付宝", xunhu: "微信支付（虎皮椒）", stripe: "银行卡、Apple Pay（Stripe）",
};
/** 首页的开张路线图 (modules/brief.ts, 2026-12-09): `live` = the cards a customer can pay with right now (on, set up, in the plan);
 *  `unready` = the methods of cards that are on but not set up (a new shop starts with 支付宝收款码 and USDT on and empty: nobody can pay
 *  with those yet, so they do not count as 「打开了一种收款方式」). */
export async function payCardStates(ctx: Ctx): Promise<{ live: { methodId: number; name: string }[]; unready: number[] }> {
  const cards = await cardsOf(ctx);
  const extra=connections(ctx);
  return {
    live: cards.filter((c) => c.on && c.ready && c.allowed).map((c) => ({ methodId: c.methodId, name: PAY_CARD_TITLE[c.kind] })).concat(extra.filter(x=>x.specIds.length).map(({methodId,name})=>({methodId,name}))),
    unready: cards.filter((c) => c.on && !(c.ready && c.allowed) && c.methodId > 0).map((c) => c.methodId).concat(extra.filter(x=>!x.specIds.length).map(x=>x.methodId)),
  };
}

const fail = (reason: string) => ({ ok: false, reason });

export const PayCardActions = {
  ...PayConnectActions,
  adminPayCards: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    // payIpCheck: 下单和付款同一个网络 is on for this shop (core/pay_ip.ts; the 总控台 switch), so the page can say so
    response: z.object({ ok: z.boolean(), reason: z.string(), cards: z.array(z.object({ kind: kindIn, name: z.string(), methodId: z.number(), on: z.boolean(), allowed: z.boolean(), locked: z.string(), ready: z.boolean(), missing: z.string(), detail: z.record(z.string(), z.unknown()) })), payIpCheck: z.boolean().default(false) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminPayCards");
      if (!auth.ok) return { ok: false, reason: auth.reason, cards: [], payIpCheck: false };
      return { ok: true, reason: "ok", cards: await cardsOf(ctx), payIpCheck: payIpCheckOn(ctx) };
    },
  }),

  /** what a card keeps: the 收款码's receiver (and Alipay link), or the BBpay keys (write-only; empty = keep). Never turns a card on. */
  adminPayCardSave: defineAction({
    request: z.object({
      apiKey: z.string().optional(), kind: kindIn,
      receiver: z.string().max(100).optional(), payUrl: z.string().max(500).optional(),
      bbpayKey: z.string().max(200).optional(), bbpaySecret: z.string().max(200).optional(),
      // 微信支付（虎皮椒）: the account's AppID and AppSecret (write-only; empty = keep), and the owner's tick under the risk notice
      xunhuAppId: z.string().max(100).optional(), xunhuAppSecret: z.string().max(200).optional(), riskAccepted: z.boolean().optional(),
      // Stripe: the owner's restricted key (write-only; empty = keep); the webhook secret is made by 测试连接, never typed
      stripeKey: z.string().max(300).optional(),
      // 手续费: what the customer pays on top, in percent; only on the cards that charge through a gateway
      feePercent: z.number().min(0).max(30).optional(),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), instanceKey: z.string().default("") }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminPayCardSave", `pay_card:${args.kind}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, instanceKey: "" };
      const who = { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId };
      const db = sq(ctx);
      const def = CARD[args.kind];
      if (def.feature && !featureAllowed(ctx, def.feature)) return { ok: false, reason: lockedFor(ctx, args.kind), instanceKey: "" };
      if (args.feePercent !== undefined) {
        const rate = Math.round(args.feePercent * 100) / 10000;
        if (isGateway(args.kind)) {
          const inst = gatewayInstance(ctx, args.kind);
          if (!inst) return { ok: false, reason: args.kind === "bbpay" ? "missing: 先填 BBpay 密钥和签名密钥，再设手续费" : args.kind === "xunhu" ? "missing: 先填虎皮椒的 AppID 和 AppSecret，再设手续费" : "missing: 先填 Stripe 密钥，再设手续费", instanceKey: "" };
          db.query("UPDATE api_instances SET config_json = ? WHERE id = ?").run(JSON.stringify({ ...parse(inst.config_json), fee_rate: rate }), inst.id);
        } else if (args.kind === "alipay_official") {
          db.query("INSERT INTO settings (key, value) VALUES ('alipay_wap_fee_rate', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(rate));
        } else return { ok: false, reason: "no_fee: 这种收款方式不能加手续费", instanceKey: "" };
        await audit(ctx, auth.caller.operatorType, "pay_card.saved", `pay_card:${args.kind}`, { feePercent: args.feePercent }, who);
        ctx.invalidateQueries();
        await tellOwnerPaymentChanged(ctx, `「${CARD[args.kind]?.name ?? args.kind}」的手续费改成了 ${args.feePercent}%`);
        return { ok: true, reason: "saved", instanceKey: "" };
      }
      if (args.kind === "qr_alipay" || args.kind === "qr_wechat") {
        const which = args.kind === "qr_alipay" ? "alipay" : "wechat";
        const payUrl = (args.payUrl ?? "").trim();
        if (payUrl && !/^https:\/\//i.test(payUrl)) return { ok: false, reason: "bad_url: 收款链接要以 https:// 开头", instanceKey: "" };
        const m = cardMethod(ctx, args.kind);
        const cfg = { ...parse(m?.config_json), receiver: (args.receiver ?? "").trim(), ...(which === "alipay" ? { payUrl } : {}) };
        if (m) db.query("UPDATE payment_methods SET config_json = ? WHERE id = ?").run(JSON.stringify(cfg), m.id);
        else db.query("INSERT INTO payment_methods (name, method_key, description, config_json, bound_instance_key, is_active, sort_order) VALUES (?, ?, '', ?, '', 0, 0)").run(def.name, def.methodKey, JSON.stringify(cfg));
        // the payment page reads the 支付 settings first: a receiver set there follows the card
        if (setting(ctx, `${which}_receiver`)) db.query("UPDATE settings SET value = ? WHERE key = ?").run(cfg.receiver, `${which}_receiver`);
        await audit(ctx, auth.caller.operatorType, "pay_card.saved", `pay_card:${args.kind}`, { receiver: cfg.receiver, payUrl: which === "alipay" ? payUrl : undefined }, who);
        ctx.invalidateQueries();
        await tellOwnerPaymentChanged(ctx, `「${CARD[args.kind as PayCardKind]?.name ?? args.kind}」的收款设置改了`);
        return { ok: true, reason: "saved", instanceKey: "" };
      }
      if (args.kind === "stripe") return saveStripe(ctx, args.stripeKey ?? "", args.riskAccepted, auth.caller, who);
      if (args.kind === "bbpay" || args.kind === "xunhu") {
        const g = GATEWAY_CARD[args.kind]!;
        const bb = args.kind === "bbpay";
        const key = ((bb ? args.bbpayKey : args.xunhuAppId) ?? "").trim(), secret = ((bb ? args.bbpaySecret : args.xunhuAppSecret) ?? "").trim();
        if (bb && key && !/^bbp_(live|test)_[A-Za-z0-9_-]+$/.test(key)) return { ok: false, reason: "bad_key: BBpay 密钥以 bbp_live_ 或 bbp_test_ 开头", instanceKey: "" };
        if (bb && secret && !/^whsec_[A-Za-z0-9_-]+$/.test(secret)) return { ok: false, reason: "bad_secret: 签名密钥以 whsec_ 开头", instanceKey: "" };
        if (!bb && key && !XUNHU_ID.test(key)) return { ok: false, reason: "bad_key: AppID 只有字母、数字、- 和 _，没有空格。请从虎皮椒后台「支付渠道管理 › 我的支付渠道」原样复制", instanceKey: "" };
        if (!bb && secret && !XUNHU_SECRET.test(secret)) return { ok: false, reason: "bad_secret: AppSecret 只有字母、数字、- 和 _，没有空格。请从虎皮椒后台原样复制", instanceKey: "" };
        let inst = gatewayInstance(ctx, args.kind);
        if (!inst) {
          if (!key || !secret) return { ok: false, reason: bb ? "missing: 第一次要把 BBpay 密钥和签名密钥都填上" : "missing: 第一次要把 AppID 和 AppSecret 都填上", instanceKey: "" };
          const taken = (n: string) => !!db.query("SELECT 1 FROM api_instances WHERE lower(name) = lower(?) UNION SELECT 1 FROM email_instances WHERE lower(name) = lower(?)").get(n, n);
          const keyTaken = (k: string) => !!db.query("SELECT 1 FROM api_instances WHERE key = ?").get(k);
          let name = g.name, n = 2; while (taken(name)) name = `${g.name} ${n++}`;
          let code = g.code, c = 2; while (keyTaken(code)) code = `${g.code}-${c++}`;
          // a new 虎皮椒 account adds no fee until the owner sets one on the card (the old 3% default was aiqq.io's own)
          db.query("INSERT INTO api_instances (key, name, type, enabled, env_ref, config_json, mode, capabilities_json, test_status, base_url, auth_type, timeout_sec, retry_count, notes, status) VALUES (?, ?, ?, 0, '', ?, 'live', '{}', 'untested', '', 'none', 10, 0, ?, 'draft')")
            .run(code, name, g.type, bb ? "{}" : JSON.stringify({ fee_rate: 0 }), bb ? "收款页「支付宝自动到账」卡片建的" : "收款页「微信支付（虎皮椒）」卡片建的");
          inst = gatewayInstance(ctx, args.kind)!;
          await audit(ctx, auth.caller.operatorType, "instance.created", `instance:${code}`, { name, type: g.type, from: "pay_card" }, who);
        }
        if (!bb && args.riskAccepted !== undefined) {
          // the tick under the risk notice: on = now (who and when go in the 操作记录), off = asked again before the card opens
          const cfg = parse(inst.config_json);
          if (args.riskAccepted) { cfg.risk_ok_at = now(); cfg.risk_ok_by = auth.caller.operatorId ?? auth.caller.operatorType; } else { delete cfg.risk_ok_at; delete cfg.risk_ok_by; }
          db.query("UPDATE api_instances SET config_json = ? WHERE id = ?").run(JSON.stringify(cfg), inst.id);
          inst = { ...inst, config_json: JSON.stringify(cfg) };
          await audit(ctx, auth.caller.operatorType, args.riskAccepted ? "pay_card.risk_accepted" : "pay_card.risk_withdrawn", `pay_card:${args.kind}`, { instance: inst.key, notice: XUNHU_RISK_VERSION }, who);
          // the tick taken back: the card goes off too (orders already placed are handled as before)
          const m = cardMethod(ctx, args.kind);
          if (!args.riskAccepted && m && m.is_active === 1) {
            db.query("UPDATE payment_methods SET is_active = 0 WHERE id = ?").run(m.id);
            await audit(ctx, auth.caller.operatorType, "pay_card.off", `payment_method:${m.id}`, { kind: args.kind, name: m.name, why: "risk_withdrawn" }, who);
          }
        }
        if (key || secret) {
          const cfg = parse(inst.config_json);
          if (key) { cfg.api_key_enc = sealSecret(key); delete cfg.api_key; }
          if (secret) { cfg.api_secret_enc = sealSecret(secret); delete cfg.api_secret; }
          // new keys are tested again before the card can take money; the card stays as it is until then
          db.query("UPDATE api_instances SET config_json = ?, mode = 'live', test_status = 'untested', last_test_ok = 0 WHERE id = ?").run(JSON.stringify(cfg), inst.id);
          await audit(ctx, auth.caller.operatorType, "instance.updated", `instance:${inst.key}`, { keys: [key ? "api_key" : "", secret ? "api_secret" : ""].filter(Boolean), from: "pay_card" }, who);
        }
        ctx.invalidateQueries();
        if (bb) await tellOwnerPaymentChanged(ctx, "「支付宝（自动确认）」BBpay 的密钥改了");
        else if (key || secret) await tellOwnerPaymentChanged(ctx, "「微信支付（虎皮椒）」的 AppID / AppSecret 改了");
        return { ok: true, reason: "saved", instanceKey: inst.key };
      }
      return { ok: false, reason: "nothing_to_save: 这张卡片的设置在它自己的页面里", instanceKey: "" };
    },
  }),

  /** 打开 = the card's method on, on every product (products still on their own old payment options are left alone); 关掉 = off */
  adminPayCardSwitch: defineAction({
    request: z.object({ apiKey: z.string().optional(), kind: kindIn, on: z.boolean() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), linked: z.number().default(0), legacy: z.number().default(0) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminPayCardSwitch", `pay_card:${args.kind}`);
      if (!auth.ok) return { ...fail(auth.reason), linked: 0, legacy: 0 };
      const who = { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId };
      const db = sq(ctx);
      const def = CARD[args.kind];
      let m = cardMethod(ctx, args.kind);
      if (!args.on) {
        if (m && m.is_active === 1) {
          db.query("UPDATE payment_methods SET is_active = 0 WHERE id = ?").run(m.id);
          await audit(ctx, auth.caller.operatorType, "pay_card.off", `payment_method:${m.id}`, { kind: args.kind, name: m.name }, who);
          ctx.invalidateQueries();
        }
        return { ok: true, reason: "off", linked: 0, legacy: 0 };
      }
      if (def.feature && !featureAllowed(ctx, def.feature)) return { ...fail(lockedFor(ctx, args.kind)), linked: 0, legacy: 0 };
      const card = (await cardsOf(ctx)).find((c) => c.kind === args.kind)!;
      if (!card.ready) return { ...fail(`not_ready: ${card.missing}`), linked: 0, legacy: 0 };
      let bound = m?.bound_instance_key ?? "";
      if (isGateway(args.kind)) {
        const inst = gatewayInstance(ctx, args.kind)!;
        bound = inst.key;
        if (inst.enabled !== 1 || inst.mode !== "live") {
          db.query("UPDATE api_instances SET enabled = 1, mode = 'live', status = 'enabled' WHERE id = ?").run(inst.id);
          await audit(ctx, auth.caller.operatorType, "instance.lifecycle", `instance:${inst.key}`, { action: "enable", from: "pay_card" }, who);
        }
      }
      if (!m) {
        db.query("INSERT INTO payment_methods (name, method_key, description, config_json, bound_instance_key, is_active, sort_order) VALUES (?, ?, '', '{}', ?, 1, 0)").run(def.name, def.methodKey, bound);
        m = cardMethod(ctx, args.kind)!;
      } else {
        db.query("UPDATE payment_methods SET is_active = 1, bound_instance_key = ? WHERE id = ?").run(bound, m.id);
      }
      const { linked, legacy } = linkToAllProducts(ctx, m.id);
      await audit(ctx, auth.caller.operatorType, "pay_card.on", `payment_method:${m.id}`, { kind: args.kind, name: m.name, linked, legacy, at: now() }, who);
      ctx.invalidateQueries();
      return { ok: true, reason: "on", linked, legacy };
    },
  }),
};
