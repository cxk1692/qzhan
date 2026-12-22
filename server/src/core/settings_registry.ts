// 地基 A · 设置登记表 (统一规范 第 7 条).
//
// Every setting the code reads is listed here once: key, type, default, range,
// the admin page it belongs to, whether it is a secret (write-only, never sent
// back), and what a change needs (fresh TOTP / 24 h delay / audit / alert).
//
// adminUpdateSetting's allow-list and validation come from this table (it used
// to be a hand-written ALLOWED set plus a chain of ifs). The storefront's
// public settings, the step-up list in auth.ts and the write-only redaction in
// adminGetPaymentSettings come from here too.
//
// Runtime state (watchdog counters, one-off migration marks) is NOT a setting:
// it lives in job_state (core/job_state.ts, migration 0200 moved it).
import type { Ctx } from "../space-sdk";
import { settingRaw } from "./db";
import { GPT_PLATFORMS } from "./gpt_platforms";
import { isSelfHosted } from "./hosted";
import { SELF_HOSTED_WORDS } from "./plan";
import { shopIntroRefusal } from "./platform";

export type SettingType = "int" | "number" | "bool01" | "string" | "enum" | "email_from" | "address" | "model" | "timezone" | "text" | "secret";
export type SettingPage = "支付" | "风控" | "邮件" | "合作伙伴" | "推广员" | "抽奖" | "分享" | "站点" | "法律" | "账号安全" | "AI客服" | "GPT代充" | "批发商" | "看门狗" | "翻译" | "部署" | "系统";

export type SettingDef = {
  key: string;
  label: string;
  page: SettingPage;
  type: SettingType;
  default: string;
  /** inclusive range for int / number */
  min?: number;
  max?: number;
  /** a strict lower bound (value must be > minExclusive) */
  minExclusive?: number;
  options?: readonly string[];
  /** editable through adminUpdateSetting (false: managed by its own admin action, or read-only) */
  editable: boolean;
  /** write-only: never returned to any page */
  secret?: boolean;
  /** shown to the storefront (getStorefront) */
  public?: boolean;
  /** a browser session needs a fresh TOTP (step-up) to change it */
  stepUp?: boolean;
  /** a change waits 24 h (delayed-effect module); planned for receiving accounts */
  delay24h?: boolean;
  /** what the audit row shows: the value, or only "(updated)" */
  auditValue?: boolean;
  /** alerts.emit kind sent on every change (never throttled) */
  alertKind?: string;
  /** older keys merged into this one (read when this one is empty) */
  aliases?: readonly string[];
  /** feature switches this one depends on (for the switches page) */
  dependsOn?: readonly string[];
  /** the refusal text when the value is out of range ("setting_invalid: …") */
  invalid?: string;
  /** extra check that needs the database; returns a refusal or "" */
  check?: (ctx: Ctx, value: string) => Promise<string> | string;
};

const INVALID = (msg: string) => `setting_invalid: ${msg}`;
const selfOnly = () => (isSelfHosted() ? "" : INVALID("托管店的这一项由 Q站 设置"));

// risk_confirm_min / _max: whole number 0–100, min ≤ max, max below the admin-review threshold
function riskConfirmCheck(key: "risk_confirm_min" | "risk_confirm_max") {
  return (ctx: Ctx, value: string): string => {
    const v = Number(value.trim());
    if (value.trim() === "" || !Number.isInteger(v) || v < 0 || v > 100) return INVALID("风险分要填 0–100 的整数");
    const num = (k: string, d: number) => { const n = Number(settingRaw(ctx, k, String(d)).trim()); return Number.isFinite(n) ? n : d; };
    const min = key === "risk_confirm_min" ? v : num("risk_confirm_min", 30);
    const max = key === "risk_confirm_max" ? v : num("risk_confirm_max", 49);
    if (min > max) return INVALID("确认链接的最低分不能高于最高分");
    const threshold = Number(settingRaw(ctx, "risk_score_threshold", "50").trim()) || 50;
    if (max >= threshold) return INVALID(`确认链接的最高分要低于人工审核分数线（${threshold}）`);
    return "";
  };
}

// themes the storefront knows (actions.ts AGENT_THEME_IDS is this list)
export const SITE_THEMES = ["blackgold", "starry", "jelly", "mono", "macaron"] as const;
/** 店铺模板 (B 端清单第 2c 步): "" = the classic shop; the single-page shop in three colours */
// "" = 商城版; lite-* = 单页版; show-* = 橱窗版, menu-* = 价目单版 (2026-12-03, web/src/ShowcaseShop.tsx). The page's own list is
// web/src/brand.ts PAGE_TEMPLATES (tests/shop-showcase.test.ts keeps the two in step).
export const SHOP_TEMPLATES = ["", "lite-blue", "lite-orange", "lite-dark", "show-white", "show-black", "show-color", "show-night", "menu-paper", "menu-night"] as const;

// GPT 自动代充 (main 2026-10-28, 0194). modules/gpt_auto.ts reads GPT_AUTO_SETTINGS, built from this list.
export type GptSettingKind = "bool" | "usd" | "int" | "text" | "regions" | "platform";
export const GPT_AUTO_DEFS: readonly { key: string; def: string; label: string; kind: GptSettingKind; min?: number; max?: number }[] = [
  { key: "gpt_auto_enabled", def: "0", label: "GPT 自动代充总开关", kind: "bool" },
  { key: "gpt_fee_buffer_usd", def: "1.00", label: "每单余量（美元）", kind: "usd" },
  { key: "gpt_balance_alert_usd", def: "150", label: "商户余额提醒线（美元）", kind: "usd" },
  { key: "gpt_max_inflight", def: "5", label: "同时处理上限", kind: "int", min: 1, max: 5 },
  { key: "gpt_pool_target", def: "3", label: "卡池好卡数量", kind: "int", min: 0, max: 20 },
  { key: "gpt_auto_card_product_code", def: "", label: "自动开卡产品码", kind: "text" },
  { key: "gpt_auto_card_initial_usd", def: "20", label: "开卡首充（美元）", kind: "usd" },
  { key: "gpt_pool_auto_adopt", def: "1", label: "自动把 OrbitCard 上的卡加进卡池", kind: "bool" },
  { key: "gpt_card_max_success", def: "5", label: "每张卡最多成功几次（满了自动退卡）", kind: "int", min: 1, max: 100 },
  { key: "gpt_max_cards_per_order", def: "2", label: "每单最多用几张卡", kind: "int", min: 1, max: 5 },
  { key: "gpt_region_allowlist", def: "", label: "地区白名单", kind: "regions" },
  { key: "gpt_region_min_success_pct", def: "90", label: "地区最低成功率 %", kind: "int", min: 0, max: 100 },
  { key: "gpt_daily_cap", def: "20", label: "每天最多卖几单", kind: "int", min: 0, max: 100000 },
  { key: "gpt_default_platform", def: "", label: "默认代充平台", kind: "platform" }, // "" = GPT_DEFAULT_PLATFORM
];
/** "" when the value is fine, else a plain reason (the rules main shipped in gpt_auto.ts checkGptSetting). */
export function checkGptValue(d: { kind: GptSettingKind; min?: number; max?: number }, value: string): string {
  const v = value.trim();
  if (d.kind === "bool") return ["0", "1"].includes(v) ? "" : INVALID("开关只能填 0 或 1");
  if (d.kind === "usd") return /^\d{1,6}(\.\d{1,2})?$/.test(v) ? "" : INVALID("要填美元金额，最多两位小数");
  if (d.kind === "int") return /^\d+$/.test(v) && Number(v) >= (d.min ?? 0) && Number(v) <= (d.max ?? 1e9) ? "" : INVALID(`要填 ${d.min ?? 0} 到 ${d.max} 之间的整数`);
  if (d.kind === "regions") return v === "" || /^[A-Za-z]{2}(\s*,\s*[A-Za-z]{2})*$/.test(v) ? "" : INVALID("地区白名单填两位地区代码，用逗号隔开（如 PH,US），空着 = 用 OrbitCard 默认地区");
  if (d.kind === "platform") return v === "" || GPT_PLATFORMS.some((p) => p.key === v) ? "" : INVALID("没有这个代充平台");
  return v.length <= 64 ? "" : INVALID("太长了");
}
function gptSettingDef(d: (typeof GPT_AUTO_DEFS)[number]): SettingDef {
  // the master switch needs a fresh TOTP (main 2026-10-28 put it in auth.ts STEP_UP_SETTINGS)
  return { key: d.key, label: d.label, page: "GPT代充", type: "string", default: d.def, editable: true, auditValue: true, stepUp: d.key === "gpt_auto_enabled" ? true : undefined, check: (_ctx, v) => checkGptValue(d, v) };
}
// 合作伙伴自有域名 (agent-domain-selfserve, 0207). modules/agent_domains.ts reads AGENT_DOMAIN_SETTINGS, built from this list.
export type AgentDomainSettingKind = "bool" | "int" | "host" | "list";
export const AGENT_DOMAIN_DEFS: readonly { key: string; def: string; label: string; kind: AgentDomainSettingKind; min?: number; max?: number }[] = [
  { key: "agent_domain_selfserve_enabled", def: "0", label: "合作伙伴自助绑定域名总开关", kind: "bool" },
  { key: "agent_domain_max_per_agent", def: "3", label: "每个合作伙伴最多几个域名", kind: "int", min: 1, max: 20 },
  { key: "cf_saas_cname_target", def: "edge.aiqq.io", label: "合作伙伴 CNAME 指向（SaaS 边缘主机名）", kind: "host" },
  { key: "agent_domain_free_suffixes", def: "cc.cd,us.kg,eu.org,dpdns.org,qzz.io", label: "免费域名后缀（提示风险）", kind: "list" },
];
// same rule as actions.ts DOMAIN_RE
const HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** "" when the value is fine, else a plain reason (the rules the agent-domains branch shipped in checkAgentDomainSetting). */
export function checkAgentDomainValue(d: { kind: AgentDomainSettingKind; min?: number; max?: number }, value: string): string {
  const v = value.trim();
  if (d.kind === "bool") return ["0", "1"].includes(v) ? "" : INVALID("开关只能填 0 或 1");
  if (d.kind === "int") return /^\d+$/.test(v) && Number(v) >= (d.min ?? 0) && Number(v) <= (d.max ?? 1e9) ? "" : INVALID(`要填 ${d.min} 到 ${d.max} 之间的整数`);
  if (d.kind === "host") return HOST_RE.test(v.toLowerCase()) ? "" : INVALID("要填一个主机名，例如 edge.aiqq.io");
  return v.split(/[,，\s]+/).filter(Boolean).every((x) => HOST_RE.test(x.toLowerCase()) || /^[a-z0-9-]{2,63}\.[a-z]{2,63}$/.test(x.toLowerCase())) ? "" : INVALID("后缀用逗号隔开，例如 cc.cd,us.kg");
}
function agentDomainSettingDef(d: (typeof AGENT_DOMAIN_DEFS)[number]): SettingDef {
  return { key: d.key, label: d.label, page: "合作伙伴", type: "string", default: d.def, editable: true, auditValue: true, check: (_ctx, v) => checkAgentDomainValue(d, v) };
}

// partner_key_login_until: "" or a real calendar day (same rule as auth.ts validKeyLoginUntil)
function validDay(v: string): boolean {
  if (v === "") return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export const SETTINGS: SettingDef[] = [
  // ---- 支付 ----
  { key: "global_usdt_rate", label: "商品付款汇率（USDT）", page: "支付", type: "number", default: "7", minExclusive: 0, editable: true, auditValue: true, invalid: "product_rate_invalid: 商品付款汇率必须是正数" },
  { key: "usdt_address", label: "USDT 收款地址", page: "支付", type: "address", default: "", editable: true, stepUp: true, delay24h: true, alertKind: "usdt_address_usdt_address" },
  { key: "usdt_bsc_address", label: "USDT BSC 收款地址", page: "支付", type: "address", default: "", editable: true, stepUp: true, delay24h: true, alertKind: "usdt_address_usdt_bsc_address" },
  { key: "usdt_network", label: "USDT 网络说明", page: "支付", type: "string", default: "", editable: true },
  { key: "usdt_amount_tolerance", label: "USDT 金额容差", page: "支付", type: "number", default: "0.01", min: 0, editable: true, invalid: INVALID("要填不小于 0 的数字") },
  { key: "usdt_required_confirmations", label: "USDT 最少确认数", page: "支付", type: "int", default: "5", min: 0, editable: false, aliases: ["usdt_min_confirmations"] },
  { key: "usdt_plasma_required_confirmations", label: "Plasma 最少确认数（单独覆盖）", page: "支付", type: "int", default: "", min: 0, editable: false },
  { key: "alipay_receiver", label: "支付宝收款人", page: "支付", type: "string", default: "", editable: true, stepUp: true },
  { key: "alipay_note", label: "支付宝付款备注", page: "支付", type: "text", default: "", editable: true },
  { key: "alipay_payment_url", label: "支付宝付款链接", page: "支付", type: "string", default: "", editable: true, stepUp: true },
  { key: "alipay_qr_url", label: "支付宝收款码", page: "支付", type: "string", default: "", editable: true, stepUp: true },
  // 微信收款码 (B 端第 2d 步): a WeChat 经营码 the owner uploads; the customer pays, fills in the 交易单号, the owner confirms
  { key: "wechat_receiver", label: "微信收款人", page: "支付", type: "string", default: "", editable: true, stepUp: true },
  { key: "wechat_note", label: "微信付款备注", page: "支付", type: "text", default: "", editable: true },
  { key: "wechat_qr_url", label: "微信收款码", page: "支付", type: "string", default: "", editable: true, stepUp: true },
  { key: "alipay_wap_fee_rate", label: "支付宝手续费率", page: "支付", type: "number", default: "0.02", min: 0, max: 1, editable: true, auditValue: true, invalid: INVALID("支付宝手续费率必须是 0-1 的数字") },
  { key: "alipay_page_pay_enabled", label: "电脑网站支付宝（page.pay）", page: "支付", type: "bool01", default: "0", editable: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "rich_content_enabled", label: "商品富文本详情", page: "站点", type: "bool01", default: "0", editable: true, public: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "banners_enabled", label: "横幅和公告", page: "站点", type: "bool01", default: "0", editable: true, public: true, invalid: INVALID("开关只能填 0 或 1") },
  // 添加到手机主屏幕 (modules/home_screen.ts): the tip in the shop (on unless the owner turns it off); the phone icon the owner made
  // 让货名单收录 (modules/hmd_listing.ts): "" = the owner has not been asked yet (a shop from before v1.4.0): nothing is made or sent
  { key: "hmd_listing", label: "让货名单（比价网站）收录这家店", page: "站点", type: "bool01", default: "", editable: false, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "hmd_verify", label: "货名单验证码（认领这家店用）", page: "站点", type: "string", default: "", editable: false, auditValue: true },
  { key: "home_screen_tip", label: "店里提示「添加到手机主屏幕」", page: "站点", type: "bool01", default: "1", editable: true, public: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "home_icon_stamp", label: "手机桌面图标（店主做的）", page: "站点", type: "string", default: "", editable: false },
  { key: "home_icon_from", label: "手机桌面图标是用什么做的", page: "站点", type: "string", default: "", editable: false },
  // 停止零售 (B 端清单第 0 步, core/retail.ts): the date for the banner, the switch (a fresh code), the notice
  { key: "retail_closing_at", label: "停止零售日期", page: "站点", type: "string", default: "", editable: true, public: true, auditValue: true, check: (_ctx, v) => (!v || /^\d{4}-\d{2}-\d{2}$/.test(v) ? "" : INVALID("日期格式 YYYY-MM-DD")) },
  { key: "retail_closed", label: "停止零售（新单入口全部关闭）", page: "站点", type: "bool01", default: "0", editable: true, public: true, auditValue: true, stepUp: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "retail_closed_notice", label: "停止零售公告", page: "站点", type: "text", default: "", editable: true, public: true },
  { key: "uploads_enabled", label: "后台上传图片", page: "站点", type: "bool01", default: "0", editable: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "xunhu_fee_rate", label: "微信支付手续费率", page: "支付", type: "number", default: "0.03", min: 0, max: 1, editable: true, auditValue: true, invalid: INVALID("微信支付手续费率必须是 0-1 的数字") },
  { key: "alipay_daily_limit", label: "支付宝每日限额", page: "支付", type: "string", default: "20000", editable: true },
  { key: "alipay_current_instance", label: "当前收款的支付宝账号", page: "支付", type: "string", default: "", editable: false },
  { key: "blockchain_mode", label: "链上核验模式", page: "支付", type: "string", default: "", editable: false },
  { key: "pending_order_timeout_min", label: "网关待支付超时（分钟）", page: "支付", type: "int", default: "30", min: 1, editable: false },
  { key: "unpaid_order_cancel_hours", label: "未付款自动取消（小时，链上核对后）", page: "支付", type: "int", default: "24", min: 1, editable: false },
  // ---- USDT 聚合收款 (phase5-usdt.md; 碰钱的开关默认关) ----
  { key: "usdt_engine_enabled", label: "USDT 自动收款新引擎（总开关）", page: "支付", type: "bool01", default: "0", editable: true, public: true, stepUp: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  // USDT 自动收款免责 (modules/usdt.ts, 2026-11-04): which version the owner accepted, and when; written by adminAcceptUsdtAutoDisclaimer
  { key: "usdt_auto_disclaimer_version", label: "USDT 自动收款免责：店主同意的版本", page: "支付", type: "string", default: "", editable: false },
  { key: "usdt_auto_disclaimer_at", label: "USDT 自动收款免责：同意的时间", page: "支付", type: "string", default: "", editable: false },
  { key: "usdt_engine_shadow", label: "USDT 新引擎只记日志（和旧流程并行对比）", page: "支付", type: "bool01", default: "0", editable: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "usdt_lock_minutes", label: "USDT 金额锁定时长（分钟）", page: "支付", type: "int", default: "30", min: 5, max: 180, editable: true, auditValue: true, invalid: INVALID("锁定时长要填 5 到 180 的整数分钟") },
  { key: "usdt_grace_minutes", label: "USDT 宽限期（分钟，锁定结束后精确金额仍算）", page: "支付", type: "int", default: "120", min: 0, max: 1440, editable: true, auditValue: true, invalid: INVALID("宽限期要填 0 到 1440 的整数分钟") },
  { key: "usdt_tail_step", label: "USDT 金额尾数步长", page: "支付", type: "number", default: "0.01", min: 0.01, max: 0.1, editable: true, auditValue: true, invalid: INVALID("尾数步长要填 0.01 到 0.1") },
  { key: "usdt_tail_max", label: "USDT 金额尾数上限", page: "支付", type: "number", default: "0.30", min: 0.01, max: 5, editable: true, auditValue: true, invalid: INVALID("尾数上限要填 0.01 到 5") },
  { key: "usdt_underpay_tolerance", label: "USDT 少付容差", page: "支付", type: "number", default: "0", min: 0, max: 1, editable: true, auditValue: true, invalid: INVALID("少付容差要填 0 到 1 USDT") },
  { key: "usdt_overpay_refund_min", label: "USDT 多付退款门槛（多出这么多才退）", page: "支付", type: "number", default: "1", min: 0, max: 100, editable: true, auditValue: true, invalid: INVALID("多付退款门槛要填 0 到 100 USDT") },
  { key: "usdt_overpay_accept_pct", label: "USDT 多付自动确认上限（%）", page: "支付", type: "int", default: "20", min: 0, max: 100, editable: true, auditValue: true, invalid: INVALID("要填 0 到 100 的整数") },
  { key: "usdt_dual_source_min_cny", label: "USDT 双源核对门槛（元）", page: "支付", type: "int", default: "1000", min: 0, max: 1000000, editable: true, auditValue: true, invalid: INVALID("双源核对门槛要填 0 到 1000000 的整数元") },
  { key: "usdt_rate_guard_pct", label: "USDT 市场价护栏（%）", page: "支付", type: "number", default: "2", min: 0, max: 50, editable: true, auditValue: true, invalid: INVALID("护栏要填 0 到 50") },
  { key: "usdt_seen_email_enabled", label: "「USDT 已到账，正在确认」邮件", page: "支付", type: "bool01", default: "0", editable: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "usdt_only_threshold_enabled", label: "满额只能用 USDT（总开关）", page: "支付", type: "bool01", default: "0", editable: true, public: true, auditValue: true, dependsOn: ["usdt_engine_enabled"], invalid: INVALID("开关只能填 0 或 1") },
  { key: "usdt_only_threshold_cny", label: "只能用 USDT 的门槛（元）", page: "支付", type: "int", default: "200", min: 1, max: 1000000, editable: true, public: true, auditValue: true, invalid: INVALID("门槛要填 1 到 1000000 的整数元") },
  { key: "usdt_only_whitelist", label: "满额也能用支付宝 / 微信的邮箱（白名单，逗号或换行分隔）", page: "支付", type: "text", default: "", editable: true, auditValue: true },
  // ---- 风控 ----
  { key: "risk_score_threshold", label: "人工审核分数线", page: "风控", type: "string", default: "50", editable: true },
  { key: "risk_refuse_score", label: "拒单分数线", page: "风控", type: "string", default: "", editable: true },
  { key: "risk_refuse_enabled", label: "高分拒单开关", page: "风控", type: "string", default: "0", editable: true },
  { key: "risk_confirm_min", label: "发货前确认链接最低分", page: "风控", type: "int", default: "30", editable: true, check: riskConfirmCheck("risk_confirm_min") },
  { key: "risk_confirm_max", label: "发货前确认链接最高分", page: "风控", type: "int", default: "49", editable: true, check: riskConfirmCheck("risk_confirm_max") },
  // main 2026-10-23: 开卡 / 卡充值 / 合作申请 per-IP and site-wide limits per hour (defaults: actions.ts APPLY_LIMIT_DEFAULTS)
  ...([["card_apply_ip_per_hour", "开卡申请：同 IP 每小时", "3"], ["card_apply_global_per_hour", "开卡申请：全站每小时", "30"], ["card_recharge_ip_per_hour", "卡充值：同 IP 每小时", "5"], ["card_recharge_global_per_hour", "卡充值：全站每小时", "60"], ["agent_apply_ip_per_hour", "合作申请：同 IP 每小时", "2"], ["agent_apply_global_per_hour", "合作申请：全站每小时", "20"]] as const)
    .map(([key, label, def]): SettingDef => ({ key, label, page: "风控", type: "int", default: def, min: 1, max: 100000, editable: true, invalid: INVALID("要填 1 到 100000 之间的整数") })),
  { key: "coupon_device_daily_limit", label: "同设备每日用券上限", page: "风控", type: "number", default: "", min: 1, editable: true, invalid: INVALID("阈值/上限必须是 ≥1 的数字") },
  { key: "big_order_hold_yuan", label: "大单先放行：金额（元，0 = 不限）", page: "风控", type: "int", default: "2000", min: 0, max: 10000000, editable: true, invalid: INVALID("要填 0 或正整数") },
  { key: "big_order_hold_qty", label: "大单先放行：件数（0 = 不限）", page: "风控", type: "int", default: "20", min: 0, max: 100000, editable: true, invalid: INVALID("要填 0 或正整数") },
  { key: "delivery_floor_enabled", label: "实付低于成本自动扣住", page: "风控", type: "bool01", default: "0", editable: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "delivery_floor_list_pct", label: "实付低于标价多少百分比扣住", page: "风控", type: "int", default: "50", min: 0, max: 100, editable: true, invalid: INVALID("要填 0 到 100 的整数") },
  // 单店版: what the 总控台 decides for a hosted shop is the owner's own setting here
  // (core/plan.ts selfBlockedWords / selfPayIpCheck); a hosted shop keeps the 总控台's
  { key: "shop_blocked_words", label: "禁售词（一行一个，留空 = 不检查）", page: "风控", type: "text", default: SELF_HOSTED_WORDS.join("\n"), editable: true, auditValue: true, check: (_ctx, v) => selfOnly() || ([...v].length > 20000 ? INVALID("禁售词最多 20000 个字") : "") },
  { key: "pay_ip_check", label: "防代付：下单和付款要同一个网络", page: "风控", type: "bool01", default: "1", editable: true, auditValue: true, check: () => selfOnly(), invalid: INVALID("开关只能填 0 或 1") },
  // ---- 两本账 / 延迟生效 (地基 B) ----
  { key: "payable_cooling_days", label: "应付账冷静期（天，交付后多久可结算）", page: "合作伙伴", type: "int", default: "0", min: 0, max: 60, editable: true, invalid: INVALID("冷静期要填 0 到 60 的整数天") },
  { key: "receiving_change_delay_enabled", label: "改收款地址 24 小时后生效（总开关）", page: "支付", type: "bool01", default: "0", editable: true, stepUp: true, invalid: INVALID("开关只能填 0 或 1") },
  // ---- 看门狗 ----
  { key: "watchdog_threshold_min", label: "看门狗超时阈值（分钟）", page: "看门狗", type: "number", default: "", min: 1, editable: true, invalid: INVALID("阈值/上限必须是 ≥1 的数字") },
  { key: "watchdog_email_cooldown_hours", label: "看门狗邮件冷却（小时）", page: "看门狗", type: "number", default: "", min: 0, editable: true, invalid: INVALID("冷却小时必须是 ≥0 的数字") },
  { key: "nudge_cooldown_hours", label: "顾客催单冷却（小时）", page: "看门狗", type: "number", default: "", min: 0, editable: true, invalid: INVALID("冷却小时必须是 ≥0 的数字") },
  { key: "restock_daily_max", label: "每日自动补货上限", page: "看门狗", type: "int", default: "", min: 0, editable: false },
  // ---- 邮件 ----
  { key: "alert_email", label: "告警收件人", page: "邮件", type: "string", default: "", editable: false },
  { key: "alert_from", label: "告警发件人", page: "邮件", type: "email_from", default: "", editable: true },
  { key: "owner_order_mail", label: "新订单提醒邮件（新付款、待核对收款、待人工发货，5 分钟合并一封）", page: "邮件", type: "bool01", default: "1", editable: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "owner_tg_silent", label: "Telegram 订单提醒不响铃", page: "邮件", type: "bool01", default: "0", editable: false, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  // Telegram 管店 (modules/tg_manage.ts): only adminTgOpsSave (the owner) writes these, never 设置
  { key: "owner_tg_ops", label: "可以在 Telegram 里操作的账号", page: "邮件", type: "text", default: "[]", editable: false },
  { key: "owner_tg_pay_cap_yuan", label: "Telegram 里确认到账：单笔上限（元）", page: "邮件", type: "int", default: "500", min: 0, editable: false },
  { key: "owner_tg_day_cap_yuan", label: "Telegram 里确认到账：每天合计上限（元）", page: "邮件", type: "int", default: "3000", min: 0, editable: false },
  { key: "email_footer_text", label: "邮件页脚", page: "邮件", type: "text", default: "", editable: true },
  { key: "email_footer_text_en", label: "邮件页脚（英文）", page: "邮件", type: "text", default: "", editable: false },
  { key: "email_monthly_quota", label: "每月发信额度", page: "邮件", type: "number", default: "", min: 0, editable: true, invalid: INVALID("要填不小于 0 的数字") },
  { key: "email_recipient_daily_max", label: "同一收件人每日上限", page: "邮件", type: "number", default: "", min: 0, editable: true, invalid: INVALID("要填不小于 0 的数字") },
  { key: "email_code_inline_max_yuan", label: "邮件里直接显示卡密的金额上限", page: "邮件", type: "number", default: "", min: 0, editable: true, invalid: INVALID("要填不小于 0 的数字") },
  // ---- 站点 ----
  { key: "contact_email", label: "联系邮箱", page: "站点", type: "string", default: "", editable: true, public: true },
  { key: "contact_intro", label: "联系说明", page: "站点", type: "text", default: "", editable: true, public: true },
  // 橱窗版 / 价目单版 (2026-12-03): the line under the shop's name on its home page; empty = the page's own line. Plain text
  // (never links or HTML), and the platform's word list for product names applies to it too
  { key: "shop_intro", label: "店铺简介", page: "站点", type: "text", default: "", editable: true, public: true, check: (ctx, v) => ([...v].length > 120 ? INVALID("店铺简介最多 120 个字") : shopIntroRefusal(ctx, v) ? INVALID(shopIntroRefusal(ctx, v)) : "") },
  { key: "site_timezone", label: "站点时区（也是结算时区）", page: "站点", type: "timezone", default: "Europe/London", editable: true, aliases: ["settlement_timezone"] },
  { key: "site_theme", label: "主站主题", page: "站点", type: "enum", default: "blackgold", options: SITE_THEMES, editable: true, public: true, invalid: INVALID("主站主题不正确，请重新选择") },
  { key: "shop_template", label: "店铺模板", page: "站点", type: "enum", default: "", options: SHOP_TEMPLATES, editable: true, public: true, invalid: INVALID("店铺模板不正确") },
  { key: "black_gold_price_ratio", label: "黑金合作价比例", page: "站点", type: "number", default: "", minExclusive: 0, max: 1, editable: true, public: true, invalid: INVALID("黑金合作价比例必须是 0-1 的数字") },
  { key: "black_gold_price_ratio_gpt", label: "黑金合作价比例（GPT）", page: "站点", type: "number", default: "", minExclusive: 0, max: 1, editable: true, public: true, invalid: INVALID("黑金合作价比例必须是 0-1 的数字") },
  { key: "app_version", label: "前台版本号", page: "站点", type: "string", default: "", editable: false, public: true },
  { key: "promo_card_enabled", label: "促销卡片开关", page: "站点", type: "string", default: "", editable: false, public: true },
  { key: "promo_card_text", label: "促销卡片文字", page: "站点", type: "string", default: "", editable: false, public: true },
  { key: "promo_card_subtext", label: "促销卡片副文字", page: "站点", type: "string", default: "", editable: false, public: true },
  { key: "promo_card_link", label: "促销卡片链接", page: "站点", type: "string", default: "", editable: false, public: true },
  // 结束合作计划 (modules/agent_program.ts): set once by adminEndAgentProgram; the storefront shows Q站 instead of the application form
  { key: "agent_program_closed", label: "合作计划已结束", page: "站点", type: "string", default: "", editable: false, public: true },
  { key: "agent_program_closed_at", label: "合作计划结束时间", page: "站点", type: "string", default: "", editable: false },
  // Q站 自助开店 (modules/qzhan_sales.ts): the 官网's checkout is off until the 总控台 is linked and this is 1
  { key: "qzhan_sales_enabled", label: "Q站 官网自助开店", page: "站点", type: "bool01", default: "0", editable: true, public: true, auditValue: true, stepUp: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "qzhan_control_public_key", label: "Q站 总控台公钥（总控台「设置」页里复制）", page: "站点", type: "string", default: "", editable: true, auditValue: true, stepUp: true },
  { key: "qzhan_bbpay_enabled", label: "Q站 官网 BBpay（支付宝）收款", page: "站点", type: "bool01", default: "0", editable: false, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  // Q站 官网 Stripe (银行卡、境外版支付宝, 2026-11-19): switched in the 总控台 「Q站 收款」 after the key passed its test
  { key: "qzhan_stripe_enabled", label: "Q站 官网 Stripe（银行卡、支付宝、微信支付）收款", page: "站点", type: "bool01", default: "0", editable: false, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  // Q站 暂停新开店: switched in the 总控台 「Q站 收款」; on = the 官网 takes no new shops,
  // renewals, upgrades and top-ups go on (modules/qzhan_sales.ts newShopsPaused)
  { key: "qzhan_new_shops_paused", label: "Q站 官网暂停新开店（总控台改）", page: "站点", type: "bool01", default: "0", editable: false, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  // Q站 邀请有奖 (modules/qzhan_invite.ts): switched and set in the 总控台 「拉新返佣」 (qzhanControlAdmin)
  { key: "qzhan_invite_enabled", label: "Q站 邀请有奖（拉新返佣）", page: "站点", type: "bool01", default: "0", editable: false, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "qzhan_invite_rules", label: "Q站 邀请有奖的比例、月数、封顶（总控台改）", page: "站点", type: "string", default: "", editable: false, auditValue: true },
  { key: "qzhan_setup_fee_yuan", label: "Q站 开通费（元，受邀期间 0）", page: "站点", type: "number", default: "0", editable: true, auditValue: true },
  // Q站 限时活动 (黑五八折, 2026-11-09): JSON, changed only from the 总控台 (「优惠码」 page → 限时活动, modules/qzhan_sales.ts)
  { key: "qzhan_promo", label: "Q站 限时活动（总控台改）", page: "站点", type: "string", default: "", editable: false, auditValue: true },
  { key: "turnstile_site_key", label: "Turnstile 站点 key", page: "站点", type: "string", default: "", editable: false, public: true },
  { key: "turnstile_secret_key", label: "Turnstile 密钥", page: "站点", type: "secret", default: "", editable: false, secret: true },
  // ---- 法律 ----
  { key: "company_legal_name", label: "公司法定名称", page: "法律", type: "string", default: "", editable: false, public: true },
  { key: "company_address", label: "公司地址", page: "法律", type: "string", default: "", editable: false, public: true },
  { key: "support_email", label: "客服邮箱", page: "法律", type: "string", default: "", editable: false, public: true },
  { key: "privacy_email", label: "隐私邮箱", page: "法律", type: "string", default: "", editable: false, public: true },
  { key: "support_hours", label: "客服时间", page: "法律", type: "string", default: "", editable: false, public: true },
  { key: "copyright_year", label: "版权年份", page: "法律", type: "string", default: "", editable: false, public: true },
  // 店铺资料 (去品牌化, B 端清单第 1 步; saved with the company card, adminSaveCompanyInfo)
  { key: "site_name", label: "站名", page: "法律", type: "string", default: "", editable: false, public: true },
  { key: "site_logo_url", label: "Logo 地址", page: "法律", type: "string", default: "", editable: false, public: true },
  { key: "tech_provider_name", label: "技术服务方（页脚一行）", page: "法律", type: "string", default: "", editable: false, public: true },
  { key: "legal_effective_date", label: "条款生效日期", page: "法律", type: "string", default: "", editable: true, public: true },
  { key: "legal_consent_required", label: "下单须勾选同意", page: "法律", type: "bool01", default: "1", editable: true, public: true, invalid: INVALID("开关只能填 0 或 1") },
  // main 2026-10-23: agents / wholesalers accept the current partner agreement before they can act (0/1, default 1 = on, as live)
  { key: "legal_partner_accept_required", label: "合作伙伴 / 批发商须接受当前合作协议", page: "法律", type: "bool01", default: "1", editable: true, invalid: INVALID("开关只能填 0 或 1") },
  // ---- 合作伙伴 ----
  { key: "agent_poster_url", label: "合作海报", page: "合作伙伴", type: "string", default: "", editable: true, public: true },
  // 合作伙伴自有收款 (phase5-self-collect.md): everything off until the master switch
  { key: "agent_self_collect_enabled", label: "合作伙伴自有收款（总开关）", page: "合作伙伴", type: "bool01", default: "0", editable: true, public: true, stepUp: true, auditValue: true, alertKind: "agent_sc_switch", invalid: INVALID("开关只能填 0 或 1") },
  { key: "agent_sc_deposit_cny", label: "自有收款保证金（元，默认每个合作伙伴）", page: "合作伙伴", type: "int", default: "1000", min: 0, max: 1000000, editable: true, stepUp: true, auditValue: true, dependsOn: ["agent_self_collect_enabled"], invalid: INVALID("保证金要填 0 到 1000000 的整数元") },
  { key: "agent_sc_stock_share_pct", label: "自收款单最多占卡池实时库存（%）", page: "合作伙伴", type: "int", default: "20", min: 0, max: 100, editable: true, auditValue: true, dependsOn: ["agent_self_collect_enabled"], invalid: INVALID("要填 0 到 100 的整数") },
  { key: "agent_sc_manual_timeout_hours", label: "收款码订单多久不确认自动取消（小时）", page: "合作伙伴", type: "int", default: "24", min: 1, max: 168, editable: true, auditValue: true, dependsOn: ["agent_self_collect_enabled"], invalid: INVALID("要填 1 到 168 的整数小时") },
  { key: "agent_sc_complaint_hours", label: "合作伙伴处理投诉的时限（小时）", page: "合作伙伴", type: "int", default: "48", min: 1, max: 720, editable: true, auditValue: true, dependsOn: ["agent_self_collect_enabled"], invalid: INVALID("要填 1 到 720 的整数小时") },
  { key: "agent_sc_low_balance_cny", label: "自有收款余额偏低提醒（元）", page: "合作伙伴", type: "int", default: "500", min: 0, max: 1000000, editable: true, auditValue: true, dependsOn: ["agent_self_collect_enabled"], invalid: INVALID("要填 0 到 1000000 的整数元") },
  { key: "agent_sc_manual_tiers", label: "收款码上限档位（每天单数,每天金额元,每个规格件数；档位用分号隔开）", page: "合作伙伴", type: "string", default: "20,2000,10;50,5000,20;100,10000,50", editable: true, auditValue: true, dependsOn: ["agent_self_collect_enabled"],
    check: (_ctx, v) => (v.split(";").every((t) => { const p = t.split(",").map((x) => Number(x.trim())); return p.length === 3 && p.every((x) => Number.isFinite(x) && x >= 0); }) ? "" : INVALID("格式：20,2000,10;50,5000,20（每档三个数，用分号隔开）")) },
  { key: "agent_sc_tier_upgrade_days", label: "无投诉多少天自动升一档", page: "合作伙伴", type: "int", default: "30", min: 1, max: 365, editable: true, auditValue: true, dependsOn: ["agent_self_collect_enabled"], invalid: INVALID("要填 1 到 365 的整数天") },
  { key: "agent_sc_fast_confirm_seconds", label: "下单后多少秒内确认算异常", page: "合作伙伴", type: "int", default: "30", min: 0, max: 3600, editable: true, auditValue: true, dependsOn: ["agent_self_collect_enabled"], invalid: INVALID("要填 0 到 3600 的整数秒") },
  // 合作伙伴自有域名 (0207): the switch (default off) and its settings; the Cloudflare keys are write-only (adminSetCfSaasKeys)
  ...AGENT_DOMAIN_DEFS.map(agentDomainSettingDef),
  { key: "cf_saas_api_token_enc", label: "Cloudflare for SaaS 令牌（密封）", page: "合作伙伴", type: "secret", default: "", editable: false, secret: true },
  { key: "cf_saas_zone_id_enc", label: "Cloudflare Zone ID（密封）", page: "合作伙伴", type: "secret", default: "", editable: false, secret: true },
  { key: "cf_account_id_enc", label: "Cloudflare Account ID（密封）", page: "合作伙伴", type: "secret", default: "", editable: false, secret: true },
  { key: "turnstile_widgets_json", label: "Turnstile widget 池（含密封的 secret）", page: "合作伙伴", type: "secret", default: "", editable: false, secret: true },
  { key: "agent_domain_migrate_deadline", label: "老合作伙伴域名迁移截止时间", page: "合作伙伴", type: "string", default: "", editable: false },
  { key: "agent_markup_platform_cut_pct", label: "平台加价抽成率 %", page: "合作伙伴", type: "number", default: "0", min: 0, max: 100, editable: true, invalid: INVALID("平台加价抽成率必须是 0-100 的数字") },
  // 合作后台权限和分级 (phase5-agent-perm.md): both switches off = today's behaviour
  { key: "agent_perm_enabled", label: "合作权限框架（总开关）", page: "合作伙伴", type: "bool01", default: "0", editable: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "agent_tiers_enabled", label: "合作伙伴分级（基础 / 认证 / 合作）", page: "合作伙伴", type: "bool01", default: "0", editable: true, auditValue: true, dependsOn: ["agent_perm_enabled"], invalid: INVALID("开关只能填 0 或 1") },
  { key: "agent_tier_certified_deposit_fen", label: "认证级保证金（分）", page: "合作伙伴", type: "int", default: "100000", min: 0, max: 100000000, editable: true, auditValue: true, invalid: INVALID("保证金要填 0 以上的整数（单位：分）") },
  { key: "agent_tier_partner_deposit_fen", label: "合作级保证金（分）", page: "合作伙伴", type: "int", default: "500000", min: 0, max: 100000000, editable: true, auditValue: true, invalid: INVALID("保证金要填 0 以上的整数（单位：分）") },
  { key: "agent_perm_suspend_on_violation", label: "合作伙伴越权时自动暂停权限", page: "合作伙伴", type: "bool01", default: "1", editable: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  // ---- 推广员 (L6, modules/referral.ts; 0280) ----
  { key: "referral_enabled", label: "推广员（总开关）", page: "推广员", type: "bool01", default: "0", editable: true, public: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "referral_rate_card_code", label: "推广提成：卡密 %", page: "推广员", type: "number", default: "5", min: 0, max: 50, editable: true, public: true, auditValue: true, invalid: INVALID("提成比例要填 0 到 50 的数字") },
  { key: "referral_rate_gpt", label: "推广提成：GPT 代充 %", page: "推广员", type: "number", default: "3", min: 0, max: 50, editable: true, public: true, auditValue: true, invalid: INVALID("提成比例要填 0 到 50 的数字") },
  { key: "referral_rate_open_card", label: "推广提成：开卡 %", page: "推广员", type: "number", default: "0", min: 0, max: 50, editable: true, public: true, auditValue: true, invalid: INVALID("提成比例要填 0 到 50 的数字") },
  { key: "referral_rate_recharge", label: "推广提成：充值 %", page: "推广员", type: "number", default: "0", min: 0, max: 50, editable: true, public: true, auditValue: true, invalid: INVALID("提成比例要填 0 到 50 的数字") },
  { key: "referral_cooling_days", label: "推广提成冷静期（天，交付后）", page: "推广员", type: "int", default: "7", min: 0, max: 60, editable: true, public: true, auditValue: true, invalid: INVALID("冷静期要填 0 到 60 的整数天") },
  { key: "referral_attribution_days", label: "推广链接有效天数（最后一次点击起）", page: "推广员", type: "int", default: "30", min: 1, max: 90, editable: true, public: true, auditValue: true, invalid: INVALID("要填 1 到 90 的整数天") },
  { key: "referral_payout_min_yuan", label: "推广打款最低金额（元）", page: "推广员", type: "int", default: "50", min: 0, max: 100000, editable: true, public: true, auditValue: true, invalid: INVALID("要填 0 到 100000 的整数") },
  { key: "referral_weekly_cap_yuan", label: "推广每人每周打款上限（元，0 = 不限）", page: "推广员", type: "int", default: "2000", min: 0, max: 1000000, editable: true, public: true, auditValue: true, invalid: INVALID("要填 0 到 1000000 的整数") },
  { key: "referral_risk_block_score", label: "风险分达到多少不给提成", page: "推广员", type: "int", default: "30", min: 0, max: 100, editable: true, auditValue: true, invalid: INVALID("要填 0 到 100 的整数") },
  { key: "referral_signup_ip_hourly", label: "同 IP 每小时最多尝试开通几次", page: "推广员", type: "int", default: "5", min: 1, max: 100, editable: true, auditValue: true, invalid: INVALID("要填 1 到 100 的整数") },
  { key: "referral_alert_same_ip", label: "同一推广员 24 小时内同 IP 几单就提醒", page: "推广员", type: "int", default: "5", min: 2, max: 1000, editable: true, auditValue: true, invalid: INVALID("要填 2 到 1000 的整数") },
  // ---- 抽奖转盘 (L7, modules/lottery.ts; 0320) ----
  { key: "lottery_enabled", label: "抽奖转盘（总开关）", page: "抽奖", type: "bool01", default: "0", editable: true, public: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "lottery_min_paid_yuan", label: "一次付款超过多少元可以抽奖", page: "抽奖", type: "number", default: "10", min: 0, max: 100000, editable: true, auditValue: true, invalid: INVALID("要填 0 到 100000 的数字") },
  { key: "lottery_count_kinds", label: "计入的订单类型（goods 商品/卡密、gpt GPT 代充、open_card 开卡、recharge 卡充值，逗号分开）", page: "抽奖", type: "string", default: "goods,gpt", editable: true, auditValue: true, check: (_ctx, v) => (v.split(",").map((s) => s.trim()).filter(Boolean).every((s) => ["goods", "gpt", "open_card", "recharge"].includes(s)) && v.trim() !== "" ? "" : INVALID("只能填 goods、gpt、open_card、recharge，用逗号分开")) },
  { key: "lottery_agent_sites", label: "合作分站上的订单也能抽奖", page: "抽奖", type: "bool01", default: "0", editable: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "lottery_daily_draws_per_person", label: "同一邮箱 / 设备 / IP 每天最多抽几次", page: "抽奖", type: "int", default: "3", min: 1, max: 100, editable: true, auditValue: true, invalid: INVALID("要填 1 到 100 的整数") },
  { key: "lottery_chance_days", label: "抽奖机会有效天数", page: "抽奖", type: "int", default: "30", min: 1, max: 365, editable: true, auditValue: true, invalid: INVALID("要填 1 到 365 的整数") },
  { key: "lottery_approval_min_yuan", label: "现金奖多少元起要人工确认", page: "抽奖", type: "number", default: "50", min: 0, max: 50000, editable: true, auditValue: true, invalid: INVALID("要填 0 到 50000 的数字") },
  { key: "lottery_cooling_days", label: "现金奖冷静期（天，交付后）", page: "抽奖", type: "int", default: "7", min: 0, max: 60, editable: true, auditValue: true, invalid: INVALID("要填 0 到 60 的整数") },
  { key: "lottery_cash_budget_day_yuan", label: "现金预算：每天（元）", page: "抽奖", type: "number", default: "150", min: 0, max: 1000000, editable: true, auditValue: true, invalid: INVALID("要填 0 到 1000000 的数字") },
  { key: "lottery_cash_budget_month_yuan", label: "现金预算：每月（元）", page: "抽奖", type: "number", default: "1500", min: 0, max: 10000000, editable: true, auditValue: true, invalid: INVALID("要填 0 到 10000000 的数字") },
  { key: "lottery_coupon_budget_month_yuan", label: "购物券面额预算：每月（元）", page: "抽奖", type: "number", default: "3000", min: 0, max: 10000000, editable: true, auditValue: true, invalid: INVALID("要填 0 到 10000000 的数字") },
  { key: "lottery_person_cash_days", label: "单人现金：多少天内只能中一次", page: "抽奖", type: "int", default: "30", min: 1, max: 365, editable: true, auditValue: true, invalid: INVALID("要填 1 到 365 的整数") },
  { key: "lottery_person_cash_max_yuan", label: "单人现金：这段时间合计上限（元，大奖除外）", page: "抽奖", type: "number", default: "100", min: 0, max: 50000, editable: true, auditValue: true, invalid: INVALID("要填 0 到 50000 的数字") },
  { key: "lottery_claim_days", label: "现金奖领取期限（天）", page: "抽奖", type: "int", default: "30", min: 1, max: 365, editable: true, auditValue: true, invalid: INVALID("要填 1 到 365 的整数") },
  { key: "lottery_swap_ratio", label: "现金换购物券的倍数", page: "抽奖", type: "number", default: "1.5", min: 1, max: 3, editable: true, auditValue: true, invalid: INVALID("要填 1 到 3 的数字") },
  { key: "lottery_cash_paused", label: "现金奖暂停（中奖率异常时自动变 1）", page: "抽奖", type: "bool01", default: "0", editable: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "lottery_rate_guard_multiple", label: "当天现金中奖率超过设定的几倍就自动暂停", page: "抽奖", type: "number", default: "2", min: 1, max: 20, editable: true, auditValue: true, invalid: INVALID("要填 1 到 20 的数字") },
  ...([["lottery_color_bg_from", "背景（上）", "#3a1d5c"], ["lottery_color_bg_mid", "背景（中）", "#1a0d2b"], ["lottery_color_bg_to", "背景（下）", "#0b0612"], ["lottery_color_cell", "中奖格", "#3b1f62"], ["lottery_color_cell_alt", "中奖格（间隔）", "#4b2a7a"], ["lottery_color_none", "谢谢参与格", "#1d1529"], ["lottery_color_gold", "金色（边框、指针、按钮）", "#C9A24D"], ["lottery_color_gold_light", "浅金（中奖字）", "#F0D58C"]] as const)
    .map(([key, label, def]): SettingDef => ({ key, label: `抽奖颜色：${label}`, page: "抽奖", type: "string", default: def, editable: true, public: true, auditValue: true, check: (_ctx, v) => (/^#[0-9a-fA-F]{6}$/.test(v.trim()) ? "" : INVALID("颜色要填 # 加 6 位十六进制，例如 #C9A24D")) })),
  // ---- 商品分享 (modules/share.ts; 0360) ----
  { key: "share_enabled", label: "商品分享（总开关）", page: "分享", type: "bool01", default: "0", editable: true, public: true, auditValue: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "share_poster_footer", label: "分享海报底部一句话（中文）", page: "分享", type: "string", default: "正品保障 · 自动发货", editable: true, auditValue: true, check: (_ctx, v) => (v.trim().length >= 1 && v.trim().length <= 30 ? "" : INVALID("海报底部一句话要填 1 到 30 个字")) },
  { key: "share_poster_footer_en", label: "分享海报底部一句话（英文）", page: "分享", type: "string", default: "Genuine products · Automatic delivery", editable: true, auditValue: true, check: (_ctx, v) => (v.trim().length >= 1 && v.trim().length <= 60 ? "" : INVALID("英文那句要填 1 到 60 个字符")) },
  // ---- 批发商 ----
  { key: "wholesaler_contact_twitter", label: "批发商联系 Twitter", page: "批发商", type: "string", default: "", editable: true },
  { key: "wholesaler_usdt_address", label: "批发商充值 USDT 地址", page: "批发商", type: "address", default: "", editable: true, stepUp: true, delay24h: true, alertKind: "usdt_address_wholesaler_usdt_address" },
  { key: "wholesaler_usdt_network", label: "批发商充值网络", page: "批发商", type: "string", default: "", editable: true },
  // main 2026-10-23 (0181): 批发商单品定价总开关, default off (was TODO(foundation) in actions.ts)
  { key: "wholesale_spec_price_enabled", label: "批发商单品定价（总开关）", page: "批发商", type: "bool01", default: "0", editable: true, auditValue: true, invalid: INVALID("批发单品定价总开关只能填 0 或 1") },
  // main 2026-10-27 (0193): 选品池「手动发货」总开关, default off
  { key: "sourced_manual_delivery_enabled", label: "选品池手动发货（总开关）", page: "合作伙伴", type: "bool01", default: "0", editable: true, auditValue: true, invalid: INVALID("手动发货开关只能填 0 或 1") },
  { key: "wholesaler_min_recharge_usdt", label: "批发商最低充值", page: "批发商", type: "string", default: "", editable: true },
  // ---- GPT 代充 ----
  { key: "gpt_auto_max_usd", label: "GPT 自动代充上限 USD", page: "GPT代充", type: "string", default: "", editable: true },
  { key: "gpt_auto_balance_alert_usd", label: "GPT 卡余额提醒 USD", page: "GPT代充", type: "string", default: "", editable: true },
  ...GPT_AUTO_DEFS.map(gptSettingDef),
  { key: "gpt_subscription_card_id", label: "GPT 履约卡（单张，旧）", page: "GPT代充", type: "string", default: "", editable: false },
  { key: "gpt_subscription_card_ids", label: "GPT 履约卡池", page: "GPT代充", type: "string", default: "", editable: false },
  // ---- 翻译 ----
  { key: "translate_enabled", label: "商品自动翻译", page: "翻译", type: "string", default: "0", editable: true, dependsOn: ["ai_anthropic_api_key"] },
  { key: "translate_model", label: "翻译模型", page: "翻译", type: "string", default: "", editable: true },
  // ---- 账号安全 ----
  // main 2026-10-23: the day web key login ends (Beijing time, YYYY-MM-DD); empty = never ends
  { key: "partner_key_login_until", label: "密钥登录停用日期", page: "账号安全", type: "string", default: "2026-11-06", editable: true, auditValue: true,
    check: (_ctx, v) => (validDay(v.trim()) ? "" : INVALID("日期要写成 2026-11-06 这样；留空表示一直可以用密钥登录")) },
  { key: "auth_session_hours", label: "登录会话时长（小时）", page: "账号安全", type: "number", default: "12", min: 1, max: 168, editable: true, invalid: INVALID("登录会话时长必须是 1-168 的小时数") },
  { key: "auth_step_up_minutes", label: "动态码二次验证有效期（分钟）", page: "账号安全", type: "number", default: "10", min: 1, max: 60, editable: true, invalid: INVALID("动态码二次验证有效期必须是 1-60 的分钟数") },
  // ---- AI 客服 ----
  { key: "ai_support_enabled", label: "AI 客服开关", page: "AI客服", type: "bool01", default: "0", editable: true, public: true, invalid: INVALID("开关只能填 0 或 1"), dependsOn: ["ai_cf_api_token"] },
  { key: "ai_support_provider", label: "AI 服务商", page: "AI客服", type: "enum", default: "cf", options: ["cf", "anthropic"], editable: true, invalid: INVALID("AI 服务商只能是 cf 或 anthropic") },
  { key: "ai_support_daily_max", label: "AI 客服每日上限", page: "AI客服", type: "int", default: "", min: 1, max: 100000, editable: true, invalid: INVALID("要填 1 到 100000 之间的整数") },
  { key: "ai_support_ip_per_10min", label: "同 IP 每 10 分钟上限", page: "AI客服", type: "int", default: "", min: 1, max: 100000, editable: true, invalid: INVALID("要填 1 到 100000 之间的整数") },
  { key: "ai_support_ip_per_day", label: "同 IP 每日上限", page: "AI客服", type: "int", default: "", min: 1, max: 100000, editable: true, invalid: INVALID("要填 1 到 100000 之间的整数") },
  { key: "ai_support_max_chars", label: "单条最长字数", page: "AI客服", type: "int", default: "", min: 1, max: 100000, editable: true, invalid: INVALID("要填 1 到 100000 之间的整数") },
  { key: "ai_support_max_turns", label: "单次对话最多轮数", page: "AI客服", type: "int", default: "", min: 1, max: 100000, editable: true, invalid: INVALID("要填 1 到 100000 之间的整数") },
  { key: "ai_support_use_articles", label: "AI 客服参考文章", page: "AI客服", type: "bool01", default: "1", editable: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "ai_support_use_products", label: "AI 客服参考商品", page: "AI客服", type: "bool01", default: "1", editable: true, invalid: INVALID("开关只能填 0 或 1") },
  { key: "ai_cf_model", label: "Workers AI 模型", page: "AI客服", type: "model", default: "", editable: true, invalid: INVALID("模型名只能是字母、数字和 @/._- 符号") },
  { key: "ai_anthropic_model", label: "备用模型", page: "AI客服", type: "model", default: "", editable: true, invalid: INVALID("模型名只能是字母、数字和 @/._- 符号") },
  { key: "ai_anthropic_api_key", label: "Anthropic API key", page: "AI客服", type: "secret", default: "", editable: false, secret: true },
  // AI 客服由平台提供 (2026-11-05): the 总控台 pushes these; the owner never sees or edits them
  { key: "ai_platform_key", label: "平台提供的 AI 钥匙", page: "AI客服", type: "secret", default: "", editable: false, secret: true },
  { key: "ai_platform_model", label: "平台提供的 AI 模型", page: "AI客服", type: "string", default: "", editable: false },
  { key: "ai_cf_api_token", label: "Cloudflare API token", page: "AI客服", type: "secret", default: "", editable: false, secret: true },
  { key: "ai_cf_account_id", label: "Cloudflare 账户 ID", page: "AI客服", type: "secret", default: "", editable: false, secret: true },
  // ---- 部署 ----
  { key: "deployment_domain", label: "部署域名", page: "部署", type: "string", default: "", editable: false },
  { key: "production_domain", label: "正式域名", page: "部署", type: "string", default: "", editable: false },
  // ---- 熔断 (L3 fills; the passphrase hash is write-only) ----
  { key: "breaker_telegram_passphrase_hash", label: "Telegram 熔断暗号（哈希）", page: "系统", type: "secret", default: "", editable: false, secret: true },
  { key: "breaker_manual_enabled", label: "手动熔断（后台按钮、Telegram 指令）", page: "系统", type: "bool01", default: "0", editable: true, stepUp: true, auditValue: true, alertKind: "breaker", invalid: INVALID("开关只能填 0 或 1") },
  { key: "breaker_auto_enabled", label: "自动熔断真的执行（总开关；关着时规则只记日志）", page: "系统", type: "bool01", default: "0", editable: true, stepUp: true, auditValue: true, alertKind: "breaker", invalid: INVALID("开关只能填 0 或 1") },
  { key: "breaker_release_per_min", label: "熔断暂停的订单「全部放行」每分钟放几单", page: "系统", type: "int", default: "10", min: 1, max: 200, editable: true, auditValue: true, invalid: INVALID("要填 1 到 200 的整数") },
];

const BY_KEY = new Map(SETTINGS.map((d) => [d.key, d] as const));
export function settingDef(key: string): SettingDef | undefined {
  return BY_KEY.get(key);
}
/** The keys adminUpdateSetting accepts (generated; was a hand-written set of ~60). */
export function editableSettingKeys(): Set<string> {
  return new Set(SETTINGS.filter((d) => d.editable).map((d) => d.key));
}
export function publicSettingKeys(): Set<string> {
  return new Set(SETTINGS.filter((d) => d.public).map((d) => d.key));
}
export function secretSettingKeys(): Set<string> {
  return new Set(SETTINGS.filter((d) => d.secret).map((d) => d.key));
}
export function stepUpSettingKeys(): Set<string> {
  return new Set(SETTINGS.filter((d) => d.stepUp).map((d) => d.key));
}

const MODEL_RE = /^[A-Za-z0-9@\/._-]{1,120}$/;
const EMAIL_FROM_RE = /^[^<>]*<[^@<>\s]+@[^@<>\s]+\.[^@<>\s]+>$|^[^@<>\s]+@[^@<>\s]+\.[^@<>\s]+$/;

/** Validate one value for adminUpdateSetting. "" when fine, else the refusal ("code: 中文说明"). */
export async function validateSetting(ctx: Ctx, key: string, value: string): Promise<string> {
  const d = BY_KEY.get(key);
  if (!d || !d.editable) return `setting_not_editable: ${key} 不在可编辑设置清单内`;
  const v = value.trim();
  const bad = d.invalid ?? INVALID(`${d.label} 的值不对`);
  const n = Number(value);
  switch (d.type) {
    case "bool01":
      if (v !== "0" && v !== "1") return bad;
      break;
    case "enum":
      if (!(d.options ?? []).includes(v)) return bad;
      break;
    case "model":
      if (!MODEL_RE.test(v)) return bad;
      break;
    case "email_from":
      if (v && !EMAIL_FROM_RE.test(v)) return INVALID("告警发件人格式：名称 <邮箱>，或只填邮箱");
      break;
    case "int":
      if (d.min !== undefined || d.max !== undefined) {
        if (!/^\d+$/.test(v)) return bad;
      }
      break;
    default:
      break;
  }
  if (d.type === "int" || d.type === "number") {
    // the old rules: some keys refuse an empty value, others treat it as NaN → refused by the range
    const needsValue = d.min !== undefined || d.max !== undefined || d.minExclusive !== undefined;
    if (needsValue) {
      if (d.key.startsWith("email_") || d.key === "usdt_amount_tolerance") { if (v === "") return bad; }
      if (!Number.isFinite(n)) return bad;
      if (d.minExclusive !== undefined && !(n > d.minExclusive)) return bad;
      if (d.min !== undefined && !(n >= d.min)) return bad;
      if (d.max !== undefined && !(n <= d.max)) return bad;
    }
  }
  if (d.check) {
    const why = await d.check(ctx, value);
    if (why) return why;
  }
  return "";
}

/** Read a setting with its default and merged aliases (site_timezone ← settlement_timezone, …). */
export function settingValue(ctx: Ctx, key: string): string {
  const d = BY_KEY.get(key);
  const own = settingRaw(ctx, key, "").trim();
  if (own) return own;
  for (const a of d?.aliases ?? []) {
    const v = settingRaw(ctx, a, "").trim();
    if (v) return v;
  }
  return d?.default ?? "";
}
