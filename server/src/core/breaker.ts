// L3 · 熔断 (docs/plans/熔断-开发清单.md A + A+, change log docs/refactor/phase5-breaker.md).
//
// Built on the foundation, not beside it:
//   site level      the BREAKER file, setBreaker / breakerLevel (core/site_gate.ts)
//   delivery        deliveryGate asks the local breakers registered here (registerLocalBreakerCheck)
//   holds           a paused sub-order is an order_holds row of source "breaker" (core/holds.ts)
//   TOTP            the breaker's own TOTP (core/identity.ts)
//   alerts          alerts.emit "breaker" / "breaker_auto" (never throttled)
//   Telegram        「熔断」「状态」 and the 「取消」 button (core/telegram.ts)
//
// What this file adds:
//   - local breakers (circuit_breakers): one scope (a spec, payment instance, coupon, agent,
//     wholesaler, feature, person, login, admin key) stopped / held / hidden; owner-only release;
//   - episodes (breaker_episodes): from level 0 → ≥1 back to 0, what the recovery report covers;
//     rules only raise, automatic at most 2; lowering is the owner's, one level at a time, with
//     the breaker TOTP and the release checklist all ticked (the recovery report looked at);
//   - the Telegram passphrase (hash only, write-only; 5 wrong in an hour lock it for an hour);
//   - the paused-delivery queue: release one (floor and risk score run again), release all at
//     breaker_release_per_min a minute (the breaker-monitor job does it).
import { createHash } from "node:crypto";
import type { Ctx } from "../space-sdk";
import { emit } from "./alerts";
import { auditRow, now, settingRaw, sq } from "./db";
import { registerLocalBreakerCheck, redeliver, floorBreach } from "./delivery_gate";
import type { SubOrderRef } from "./events";
import { addHold, releaseHolds } from "./holds";
import { breakerTotpBound, verifyBreakerTotp } from "./identity";
import { stateGet, stateSet } from "./job_state";
import { transition } from "./order_state";
import { riskBand } from "./risk";
import { appendBreakerLog, breakerLevel, breakerState, gateStatus, setBreaker, type BreakerLevel } from "./site_gate";
import { registerTelegramButton, registerTelegramCommand } from "./telegram";

export const LEVEL_NAMES = ["0（正常）", "1（停接单）", "2（停出货）", "3（全站锁定）"] as const;

// ---- local breakers ------------------------------------------------------------------------------

// agent_self_collect: one agent's own collection (合作伙伴自有收款) only; its platform-collected orders go on as usual
export const LOCAL_SCOPES = ["spec", "payment_instance", "coupon", "agent", "wholesaler", "feature", "person", "login", "admin_key", "agent_self_collect"] as const;
export type LocalScope = (typeof LOCAL_SCOPES)[number];
export const LOCAL_ACTIONS = ["stop", "hold", "hide"] as const;
export type LocalAction = (typeof LOCAL_ACTIONS)[number];
/** feature switches a local breaker can stop (清单 A 第 2 条, plus the two the rules need) */
export const FEATURES = ["refund", "payout", "lottery_cash", "ai_chat", "non_order_email", "agent_self_collect", "new_orders", "order_surge"] as const;
export type Feature = (typeof FEATURES)[number];
export const SCOPE_LABELS: Record<LocalScope, string> = {
  spec: "商品（规格）", payment_instance: "收款通道", coupon: "优惠券", agent: "合作伙伴", wholesaler: "批发商", feature: "功能",
  person: "顾客（邮箱）", login: "登录账号", admin_key: "后台账号", agent_self_collect: "合作伙伴自有收款（单个合作伙伴）",
};
export const FEATURE_LABELS: Record<Feature, string> = {
  refund: "退款", payout: "结算和打款", lottery_cash: "抽奖现金", ai_chat: "AI 客服", non_order_email: "非订单邮件",
  agent_self_collect: "合作伙伴自有收款", new_orders: "新付款的订单全部扣住", order_surge: "下单限速（强制人机验证 + 同 IP 限量）",
};

export type LocalBreaker = {
  id: number; scope_type: LocalScope; scope_id: string; action: LocalAction; reason: string; source: "manual" | "auto"; rule_key: string;
  tripped_at: number; tripped_by: string; expires_at: number | null; released_at: number | null; released_by: string; release_note: string;
};

let cache: { at: number; rows: LocalBreaker[] } = { at: 0, rows: [] };
export function invalidateLocalBreakers(): void {
  cache = { at: 0, rows: [] };
}
/** The open local breakers (re-read at most every 2 s; both processes write the table). */
export function activeLocalBreakers(ctx: Ctx): LocalBreaker[] {
  const t = now();
  if (t - cache.at > 2000) {
    try {
      cache = { at: t, rows: sq(ctx).query("SELECT * FROM circuit_breakers WHERE released_at IS NULL ORDER BY id").all() as LocalBreaker[] };
    } catch {
      cache = { at: t, rows: [] }; // table missing in a very old DB
    }
  }
  return cache.rows.filter((r) => r.expires_at === null || r.expires_at > t);
}
export function localBreakerFor(ctx: Ctx, scope: LocalScope, id: string): LocalBreaker | undefined {
  const key = String(id).trim().toLowerCase();
  return activeLocalBreakers(ctx).find((r) => r.scope_type === scope && (r.scope_id.toLowerCase() === key || r.scope_id === "*"));
}
/** Other lines ask this before paying out lottery cash, confirming self-collected payments, … */
export function featureStopped(ctx: Ctx, f: Feature): boolean {
  return !!localBreakerFor(ctx, "feature", f);
}
/** 合作伙伴自有收款 stopped for this agent: the whole feature, or this one agent (scope agent_self_collect). */
export function selfCollectStopped(ctx: Ctx, agentId: number): boolean {
  return featureStopped(ctx, "agent_self_collect") || !!localBreakerFor(ctx, "agent_self_collect", String(agentId));
}

export type TripInput = { scope: LocalScope; id: string; action?: LocalAction; reason: string; source: "manual" | "auto"; by: string; ruleKey?: string; expiresAt?: number | null };
/** Trip one local breaker (idempotent: an open one for the same scope is returned). */
export async function tripLocal(ctx: Ctx, t: TripInput): Promise<{ ok: true; id: number; already: boolean } | { ok: false; reason: string }> {
  if (!(LOCAL_SCOPES as readonly string[]).includes(t.scope)) return { ok: false, reason: "bad_scope: 不认识的熔断范围" };
  const id = String(t.id).trim();
  if (!id) return { ok: false, reason: "scope_id_required: 要写清楚停哪一个" };
  if (t.scope === "feature" && !(FEATURES as readonly string[]).includes(id)) return { ok: false, reason: "bad_feature: 不认识的功能" };
  const action = t.action ?? "stop";
  const db = sq(ctx);
  const open = db.query("SELECT id FROM circuit_breakers WHERE scope_type = ? AND lower(scope_id) = lower(?) AND released_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").get(t.scope, id, now()) as { id: number } | null;
  if (open) return { ok: true, id: open.id, already: true };
  const row = db.query("INSERT INTO circuit_breakers (scope_type, scope_id, action, reason, source, rule_key, tripped_at, tripped_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .get(t.scope, id.slice(0, 200), action, t.reason.slice(0, 500), t.source, t.ruleKey ?? "", now(), t.by.slice(0, 120), t.expiresAt ?? null) as { id: number };
  invalidateLocalBreakers();
  const what = `${SCOPE_LABELS[t.scope]} ${t.scope === "feature" ? FEATURE_LABELS[id as Feature] ?? id : id}`;
  auditRow(ctx, t.by || "system", t.source === "auto" ? "breaker.local_auto_trip" : "breaker.local_trip", `${t.scope}:${id}`, { id: row.id, action, reason: t.reason, rule: t.ruleKey ?? "" }, { operatorType: t.source === "auto" ? "system" : "owner", operatorId: t.by });
  appendBreakerLog({ kind: "local_trip", id: row.id, scope: t.scope, scopeId: id, action, reason: t.reason, source: t.source, by: t.by });
  // a time-boxed lock (a login after 5 wrong passwords) is routine: the rule's own alert covers it
  if (!t.expiresAt) {
    await emit(ctx, t.source === "auto" ? "breaker_auto" : "breaker", {
      subject: `【AI基地】${t.source === "auto" ? "自动" : ""}局部熔断：${what}`,
      body: `${what} 已${action === "hide" ? "隐藏" : action === "hold" ? "扣住" : "停用"}。\n原因：${t.reason}\n操作：${t.by}\n解除只能在后台「安全和系统 › 紧急熔断」由店主操作。`,
      todo: t.source === "auto" ? { title: `自动局部熔断：${what}`, detail: t.reason, pinned: true, escalated: true } : undefined,
    });
  }
  return { ok: true, id: row.id, already: false };
}

/** Release one local breaker (the caller checked owner + TOTP). */
export async function releaseLocal(ctx: Ctx, id: number, by: string, note: string): Promise<boolean> {
  const r = sq(ctx).query("UPDATE circuit_breakers SET released_at = ?, released_by = ?, release_note = ? WHERE id = ? AND released_at IS NULL").run(now(), by.slice(0, 120), note.slice(0, 500), id);
  if (r.changes !== 1) return false;
  invalidateLocalBreakers();
  const row = sq(ctx).query("SELECT * FROM circuit_breakers WHERE id = ?").get(id) as LocalBreaker;
  auditRow(ctx, by, "breaker.local_release", `${row.scope_type}:${row.scope_id}`, { id, note }, { operatorType: "owner", operatorId: by });
  appendBreakerLog({ kind: "local_release", id, scope: row.scope_type, scopeId: row.scope_id, by, note });
  await emit(ctx, "breaker", { subject: `【AI基地】解除局部熔断：${SCOPE_LABELS[row.scope_type]} ${row.scope_id}`, body: `由 ${by} 解除。\n说明：${note || "（没填）"}` });
  return true;
}

// The delivery gate asks these (地基 B registerLocalBreakerCheck): a spec, agent, person, or
// "hold every new order" breaker keeps the sub-order 「熔断暂停」.
type HoldInfo = { spec_id: number | null; agent_id: number | null; email: string; device_code: string; paid_at: number | null };
registerLocalBreakerCheck("l3_local", (ctx, ref) => {
  const open = activeLocalBreakers(ctx);
  if (open.length === 0) return "";
  if (ref.kind === "wholesaler_order") {
    const all = open.find((r) => r.scope_type === "wholesaler" && r.scope_id === "*");
    return all ? `批发商接口暂停：${all.reason}` : "";
  }
  if (ref.kind !== "order") {
    const nb = open.find((r) => r.scope_type === "feature" && r.scope_id === "new_orders");
    if (!nb || !TABLE_OF[ref.kind]) return "";
    let paidAt = 0;
    try { paidAt = Number((sq(ctx).query(`SELECT paid_at FROM ${TABLE_OF[ref.kind]} WHERE id = ?`).get(ref.id) as { paid_at: number | null } | null)?.paid_at ?? 0); } catch { paidAt = 0; }
    return paidAt >= nb.tripped_at ? `新订单全部扣住：${nb.reason}` : "";
  }
  let o: HoldInfo | null = null;
  try {
    o = sq(ctx).query("SELECT spec_id, agent_id, email, device_code, paid_at FROM orders WHERE id = ?").get(ref.id) as HoldInfo | null;
  } catch {
    o = null;
  }
  if (!o) return "";
  for (const r of open) {
    if (r.scope_type === "spec" && (r.action === "stop" || r.action === "hold") && (r.scope_id === "*" || r.scope_id === String(o.spec_id))) return `商品已熔断：${r.reason}`;
    if (r.scope_type === "agent" && o.agent_id !== null && (r.scope_id === "*" || r.scope_id === String(o.agent_id))) return `合作伙伴已熔断：${r.reason}`;
    if (r.scope_type === "person" && (r.scope_id.toLowerCase() === (o.email ?? "").trim().toLowerCase() || (o.device_code && r.scope_id === `device:${o.device_code}`))) return `此人的订单扣住：${r.reason}`;
    if (r.scope_type === "feature" && r.scope_id === "new_orders" && (o.paid_at ?? 0) >= r.tripped_at) return `新订单全部扣住：${r.reason}`;
  }
  return "";
});

/** A payment channel hidden by a local breaker (resolveSpecOptions leaves it out). */
export function paymentChannelHidden(ctx: Ctx, instanceKey: string, methodKey: string): boolean {
  const open = activeLocalBreakers(ctx).filter((r) => r.scope_type === "payment_instance");
  if (open.length === 0) return false;
  const keys = [instanceKey, methodKey].map((k) => (k ?? "").trim().toLowerCase()).filter(Boolean);
  return open.some((r) => r.scope_id === "*" || keys.includes(r.scope_id.toLowerCase()));
}

// ---- episodes ------------------------------------------------------------------------------------

export type Episode = { id: number; started_at: number; start_level: number; max_level: number; reason: string; started_by: string; via: string; ended_at: number | null; ended_by: string; recon_json: string; recon_at: number | null; checklist_json: string };
export function currentEpisode(ctx: Ctx): Episode | null {
  return sq(ctx).query("SELECT * FROM breaker_episodes WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1").get() as Episode | null;
}
export function lastEpisode(ctx: Ctx): Episode | null {
  return sq(ctx).query("SELECT * FROM breaker_episodes ORDER BY id DESC LIMIT 1").get() as Episode | null;
}
/** Bring the episode table in line with the level (also after the server command or a hand-edited file). */
export function syncEpisode(ctx: Ctx, by = "system", via = "sync"): Episode | null {
  const s = breakerState();
  const open = currentEpisode(ctx);
  if (s.level >= 1 && !open) {
    sq(ctx).query("INSERT INTO breaker_episodes (started_at, start_level, max_level, reason, started_by, via) VALUES (?, ?, ?, ?, ?, ?)").run(s.at || now(), s.level, s.level, s.reason.slice(0, 500), (s.by || by).slice(0, 120), via);
  } else if (s.level >= 1 && open && s.level > open.max_level) {
    sq(ctx).query("UPDATE breaker_episodes SET max_level = ? WHERE id = ?").run(s.level, open.id);
  } else if (s.level === 0 && open) {
    sq(ctx).query("UPDATE breaker_episodes SET ended_at = ?, ended_by = ? WHERE id = ?").run(now(), by.slice(0, 120), open.id);
  }
  return currentEpisode(ctx);
}

// ---- changing the site level ---------------------------------------------------------------------

export type LevelChange = { level: BreakerLevel; reason: string; by: string; via: "owner" | "telegram" | "server" | "auto" };
/** setBreaker + episode + alert + (level 3) partner sessions ended. Telegram / auto: raise only (setBreaker refuses). */
export async function changeBreakerLevel(ctx: Ctx, c: LevelChange): Promise<{ ok: true; from: BreakerLevel } | { ok: false; reason: string }> {
  const r = setBreaker(ctx, c);
  if (!r.ok) return r;
  syncEpisode(ctx, c.by, c.via);
  let ended = 0;
  if (c.level === 3 && r.from < 3) {
    // 清单 A 第 8 条: agent / wholesaler / promoter sessions all end (the owner keeps hers)
    try {
      ended = sq(ctx).query("UPDATE sessions SET revoked = 1 WHERE identity_kind != 'owner' AND revoked = 0").run().changes;
    } catch { ended = 0; }
    auditRow(ctx, c.by || "system", "breaker.partner_sessions_ended", "sessions", { ended }, { operatorType: c.via === "auto" ? "system" : "owner", operatorId: c.by });
  }
  const up = c.level > r.from;
  const viaText = { owner: "后台", telegram: "Telegram", server: "服务器命令", auto: "自动规则" }[c.via];
  await emit(ctx, c.via === "auto" ? "breaker_auto" : "breaker", {
    subject: `【AI基地】熔断${up ? "升" : "降"}档：${LEVEL_NAMES[r.from]} → ${LEVEL_NAMES[c.level]}`,
    body: `原因：${c.reason || "（没填）"}\n操作：${c.by}（${viaText}）${ended ? `\n已让 ${ended} 个合作伙伴 / 批发商会话下线。` : ""}${c.level === 0 ? "\n已经恢复正常。" : "\n解除只能在后台由店主操作（熔断专用验证码 + 检查清单），一次降一档。"}`,
    todo: c.via === "auto" ? { title: `自动熔断到 ${LEVEL_NAMES[c.level]}`, detail: c.reason, pinned: true, escalated: true } : undefined,
  });
  return r;
}

export const RELEASE_CHECKLIST = [
  { key: "cause_known", label: "出事原因已经知道" },
  { key: "culprit_handled", label: "出事的商品 / 通道 / 账号已经单独关掉，或者已修好上线" },
  { key: "recon_viewed", label: "恢复对账已经看过（平台已收、站内未记的都处理了）" },
  { key: "queue_handled", label: "熔断暂停的发货队列看过，可疑的已单独处理或退款" },
  { key: "keys_rotated", label: "如果怀疑被盗号，相关密钥和密码已经换掉（不涉及也打勾）" },
] as const;
export type ReleaseChecklist = Partial<Record<(typeof RELEASE_CHECKLIST)[number]["key"], boolean>>;

/** The owner lowers the level ONE step: breaker TOTP + every checklist item + the recovery report generated. */
export async function ownerLowerLevel(ctx: Ctx, o: { by: string; totp: string; checklist: ReleaseChecklist; note: string }): Promise<{ ok: true; from: BreakerLevel; to: BreakerLevel } | { ok: false; reason: string }> {
  const from = breakerLevel();
  if (from === 0) return { ok: false, reason: "not_tripped: 现在没有熔断" };
  if (!breakerTotpBound(ctx)) return { ok: false, reason: "breaker_totp_not_bound: 还没绑定熔断专用验证器。先在本页绑定；手机不在身边时用服务器后备命令（见说明）" };
  const missing = RELEASE_CHECKLIST.filter((i) => o.checklist[i.key] !== true);
  if (missing.length) return { ok: false, reason: `checklist_incomplete: 检查清单还有 ${missing.length} 项没勾：${missing.map((m) => m.label).join("；")}` };
  const ep = syncEpisode(ctx, o.by);
  if (ep && !ep.recon_at) return { ok: false, reason: "recon_not_viewed: 先生成并看一遍「恢复对账」，再解除" };
  if (!verifyBreakerTotp(ctx, o.totp)) {
    auditRow(ctx, o.by, "breaker.lower_bad_totp", `level:${from}`, {}, { operatorType: "owner", operatorId: o.by });
    return { ok: false, reason: "bad_totp: 紧急停止验证码不对或已经用过" };
  }
  const to = (from - 1) as BreakerLevel;
  if (ep) {
    let list: unknown[] = [];
    try { list = JSON.parse(ep.checklist_json || "[]") as unknown[]; } catch { list = []; }
    list.push({ at: now(), by: o.by, from, to, checklist: o.checklist, note: o.note });
    sq(ctx).query("UPDATE breaker_episodes SET checklist_json = ? WHERE id = ?").run(JSON.stringify(list), ep.id);
  }
  const r = await changeBreakerLevel(ctx, { level: to, reason: o.note.trim() || `店主解除一档（${LEVEL_NAMES[from]} → ${LEVEL_NAMES[to]}）`, by: o.by, via: "owner" });
  return r.ok ? { ok: true, from, to } : r;
}

export const manualBreakerOn = (ctx: Ctx) => settingRaw(ctx, "breaker_manual_enabled", "0").trim() === "1";

/**
 * The owner raises the level from the admin. Needs the manual switch on. The breaker TOTP when it is
 * bound; before it is bound, a fresh login TOTP (step-up, checked by the caller) so the button never
 * fails in an emergency.
 */
export async function ownerRaiseLevel(ctx: Ctx, o: { level: number; reason: string; by: string; totp: string; stepUpOk: boolean }): Promise<{ ok: true; from: BreakerLevel } | { ok: false; reason: string }> {
  if (!manualBreakerOn(ctx)) return { ok: false, reason: "breaker_manual_off: 手动熔断开关还没打开（安全和系统 › 紧急熔断 › 开关）" };
  if (![1, 2, 3].includes(o.level)) return { ok: false, reason: "bad_level: 只能选 1、2、3 档" };
  if (o.level <= breakerLevel()) return { ok: false, reason: "not_higher: 只能往上升档；降档请用「解除一档」" };
  if (!o.reason.trim()) return { ok: false, reason: "reason_required: 要写一句原因" };
  if (breakerTotpBound(ctx)) {
    if (!verifyBreakerTotp(ctx, o.totp)) return { ok: false, reason: "bad_totp: 紧急停止验证码不对或已经用过" };
  } else if (!o.stepUpOk) {
    return { ok: false, reason: "step_up_required: 熔断专用验证器还没绑定，这次请先输入登录用的动态验证码" };
  }
  return changeBreakerLevel(ctx, { level: o.level as BreakerLevel, reason: o.reason.trim(), by: o.by, via: "owner" });
}

// ---- Telegram ------------------------------------------------------------------------------------

const PASS_FAIL_KEY = "breaker_passphrase_failures";
const PASS_LOCK_KEY = "breaker_passphrase_locked_until";
export async function setTelegramPassphrase(ctx: Ctx, pass: string, by: string): Promise<{ ok: boolean; reason: string }> {
  const p = pass.trim();
  if (p.length < 8 || /\s/.test(p)) return { ok: false, reason: "passphrase_invalid: 暗号至少 8 个字，中间不能有空格" };
  const hash = await Bun.password.hash(p);
  sq(ctx).query("INSERT INTO settings (key, value) VALUES ('breaker_telegram_passphrase_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(hash);
  stateSet(ctx, PASS_FAIL_KEY, "[]");
  stateSet(ctx, PASS_LOCK_KEY, "0");
  auditRow(ctx, by, "breaker.passphrase_set", "breaker_telegram_passphrase_hash", { value: "(updated)" }, { operatorType: "owner", operatorId: by });
  await emit(ctx, "breaker_passphrase", { subject: "【AI基地】Telegram 熔断暗号已更改", body: `由 ${by} 在后台设置。不是你本人操作的话，请立刻登录后台检查并更换所有者密码。` });
  return { ok: true, reason: "saved" };
}
export function passphraseSet(ctx: Ctx): boolean {
  return settingRaw(ctx, "breaker_telegram_passphrase_hash", "").trim() !== "";
}
async function checkPassphrase(ctx: Ctx, pass: string): Promise<"ok" | "bad" | "locked" | "unset"> {
  const hash = settingRaw(ctx, "breaker_telegram_passphrase_hash", "").trim();
  if (!hash) return "unset";
  if (Number(stateGet(ctx, PASS_LOCK_KEY, "0")) > now()) return "locked";
  let ok = false;
  try { ok = await Bun.password.verify(pass, hash); } catch { ok = false; }
  if (ok) return "ok";
  let fails: number[] = [];
  try { fails = (JSON.parse(stateGet(ctx, PASS_FAIL_KEY, "[]")) as number[]).filter((t) => t > now() - 3600_000); } catch { fails = []; }
  fails.push(now());
  stateSet(ctx, PASS_FAIL_KEY, JSON.stringify(fails));
  if (fails.length >= 5) {
    stateSet(ctx, PASS_LOCK_KEY, String(now() + 3600_000));
    await emit(ctx, "breaker_passphrase", { subject: "【AI基地】Telegram 熔断暗号连续输错，已锁 1 小时", body: "1 小时内输错 5 次。如果不是你，Telegram 账号可能被别人拿到了：请立刻检查 Telegram 的登录设备，并在后台更换暗号。" });
  }
  return "bad";
}

registerTelegramCommand({
  word: "熔断",
  async run(ctx, args) {
    if (!manualBreakerOn(ctx)) return "手动熔断开关还没打开（后台「安全和系统 › 紧急熔断」）。";
    const level = Number(args[0]);
    const pass = args.slice(1).join(" ");
    if (![0, 1, 2, 3].includes(level) || !args[0]) return "用法：熔断 1|2|3 暗号\n1 停接单 · 2 停出货 · 3 全站锁定";
    if (level <= breakerLevel()) return `Telegram 只能升档，不能降档或解除（现在是 ${LEVEL_NAMES[breakerLevel()]}）。解除请到后台。`;
    const check = await checkPassphrase(ctx, pass);
    if (check === "unset") return "还没设置 Telegram 暗号（后台「紧急熔断」页设置）。";
    if (check === "locked") return "暗号输错太多次，已锁 1 小时。";
    if (check === "bad") {
      auditRow(ctx, "telegram", "breaker.telegram_bad_passphrase", `level:${level}`, {}, { operatorType: "owner", operatorId: "telegram" });
      return "暗号不对。";
    }
    const r = await changeBreakerLevel(ctx, { level: level as BreakerLevel, reason: "Telegram 指令", by: "telegram", via: "telegram" });
    return r.ok ? `已熔断：${LEVEL_NAMES[r.from]} → ${LEVEL_NAMES[level]}。\n解除只能在后台。` : `没有生效：${r.reason}`;
  },
});

// 「状态」: the foundation's answer plus local breakers and automatic trips waiting in their cancel window
registerTelegramCommand({
  word: "状态",
  run(ctx) {
    const g = gateStatus();
    const locals = activeLocalBreakers(ctx);
    let pending = 0;
    try { pending = (sq(ctx).query("SELECT COUNT(*) AS n FROM breaker_rule_hits WHERE outcome = 'pending'").get() as { n: number }).n; } catch { pending = 0; }
    const lines = [`网站状态`, `维护：${g.maintenance ? "开" : "关"}`, `熔断档位：${LEVEL_NAMES[g.breaker.level]}${g.breaker.reason ? `\n原因：${g.breaker.reason}` : ""}`];
    lines.push(`局部熔断：${locals.length ? locals.map((r) => `${SCOPE_LABELS[r.scope_type]} ${r.scope_type === "feature" ? FEATURE_LABELS[r.scope_id as Feature] ?? r.scope_id : r.scope_id}`).join("、") : "无"}`);
    if (pending) lines.push(`等待执行的自动熔断：${pending} 条（消息里有「取消」按钮）`);
    return lines.join("\n");
  },
});

// the 「取消」 button under an automatic trip's warning (data brk_cancel:<hit id>); the rule engine registers the handler
export function registerCancelButton(fn: (ctx: Ctx, hitId: number, by: string) => Promise<string>): void {
  registerTelegramButton("brk_cancel:", (ctx, data) => fn(ctx, Number(data.slice("brk_cancel:".length)), "telegram"));
}

// ---- the paused-delivery queue (清单 A 第 13 条) ----------------------------------------------------

export type QueueRow = { holdId: number; kind: string; id: string; reason: string; heldAt: number; specName: string; email: string; payableYuan: number; paidAt: number | null; riskScore: number; floorProblem: string; riskBand: string };
const TABLE_OF: Record<string, string> = { order: "orders", card_application: "card_applications", card_recharge: "card_recharges", gpt: "gpt_subscriptions" };

export function breakerQueue(ctx: Ctx, limit = 500): QueueRow[] {
  const holds = sq(ctx).query("SELECT id, ref_kind, ref_id, reason, created_at FROM order_holds WHERE source = 'breaker' AND released_at IS NULL ORDER BY id LIMIT ?").all(limit) as { id: number; ref_kind: string; ref_id: string; reason: string; created_at: number }[];
  const out: QueueRow[] = [];
  for (const h of holds) {
    const row: QueueRow = { holdId: h.id, kind: h.ref_kind, id: h.ref_id, reason: h.reason, heldAt: h.created_at, specName: "", email: "", payableYuan: 0, paidAt: null, riskScore: 0, floorProblem: "", riskBand: "pass" };
    if (h.ref_kind === "order") {
      const o = sq(ctx).query("SELECT * FROM orders WHERE id = ?").get(h.ref_id) as Record<string, any> | null;
      if (o) {
        row.specName = String(o.spec_name ?? ""); row.email = String(o.email ?? ""); row.payableYuan = Number(o.payable_yuan ?? 0);
        row.paidAt = o.paid_at ?? null; row.riskScore = Number(o.risk_score ?? 0);
        row.riskBand = riskBand(ctx, row.riskScore);
        try { row.floorProblem = floorBreach(ctx, o as never); } catch { row.floorProblem = ""; }
      }
    } else if (TABLE_OF[h.ref_kind]) {
      const o = sq(ctx).query(`SELECT * FROM ${TABLE_OF[h.ref_kind]} WHERE id = ?`).get(h.ref_id) as Record<string, any> | null;
      if (o) { row.email = String(o.email ?? ""); row.paidAt = o.paid_at ?? null; }
    }
    out.push(row);
  }
  out.sort((a, b) => (a.paidAt ?? a.heldAt) - (b.paidAt ?? b.heldAt));
  return out;
}

/**
 * Release one paused sub-order: the breaker hold goes, the risk score is looked at again (a score now
 * in the 人工审核 band is held for review instead), and it is sent out again through deliveryGate
 * (which checks the price floor and the local breakers again).
 */
export async function releaseBreakerHold(ctx: Ctx, ref: SubOrderRef, who: string): Promise<{ ok: boolean; reason: string; delivered: boolean }> {
  if (breakerLevel() >= 2) return { ok: false, reason: "still_level_2: 现在还是 2 档以上（停出货），先降到 1 档再放行", delivered: false };
  const n = releaseHolds(ctx, ref, { sources: ["breaker"], by: "owner", who, note: "熔断恢复后放行" });
  if (n === 0) return { ok: false, reason: "not_held: 这一单没有熔断暂停", delivered: false };
  if (ref.kind === "order") {
    const o = sq(ctx).query("SELECT risk_score, hold_status FROM orders WHERE id = ?").get(ref.id) as { risk_score: number; hold_status: string } | null;
    if (o && o.hold_status !== "risk_released" && riskBand(ctx, Number(o.risk_score ?? 0)) === "hold") {
      addHold(ctx, ref, { source: "risk", reason: `熔断恢复复查：风险分 ${o.risk_score}`, by: "system" });
      transition(ctx, "order", ref.id, { from: ["已支付"], set: { fulfillmentStatus: "风控审核", holdStatus: "risk_pending", holdReason: `熔断恢复复查：风险分 ${o.risk_score}` } });
      auditRow(ctx, who, "breaker.queue_release_to_review", ref.id, { score: o.risk_score }, { operatorType: "owner", operatorId: who });
      return { ok: true, reason: "risk_review: 风险分高，转人工审核", delivered: false };
    }
  }
  const r = await redeliver(ctx, ref);
  auditRow(ctx, who, "breaker.queue_released", `${ref.kind}:${ref.id}`, { delivered: r.delivered, reason: r.reason }, { operatorType: "owner", operatorId: who });
  return { ok: true, reason: r.reason || (r.delivered ? "delivered" : "released"), delivered: r.delivered };
}

const RELEASE_ALL_KEY = "breaker_release_all";
export function requestReleaseAll(ctx: Ctx, who: string): { ok: boolean; reason: string; queued: number } {
  if (breakerLevel() >= 2) return { ok: false, reason: "still_level_2: 现在还是 2 档以上（停出货），先降到 1 档再放行", queued: 0 };
  const queued = breakerQueue(ctx).length;
  stateSet(ctx, RELEASE_ALL_KEY, JSON.stringify({ by: who, at: now() }));
  auditRow(ctx, who, "breaker.queue_release_all", "order_holds", { queued }, { operatorType: "owner", operatorId: who });
  return { ok: true, reason: "queued", queued };
}
export function releaseAllRequested(ctx: Ctx): { by: string; at: number } | null {
  try {
    const v = JSON.parse(stateGet(ctx, RELEASE_ALL_KEY, "")) as { by: string; at: number } | null;
    return v && v.by ? v : null;
  } catch {
    return null;
  }
}
export function cancelReleaseAll(ctx: Ctx): void {
  stateSet(ctx, RELEASE_ALL_KEY, "");
}
/** Jobs (breaker-monitor, every minute): release the oldest N of the queue while 「全部放行」 is on. */
export async function processReleaseQueue(ctx: Ctx): Promise<{ released: number; left: number }> {
  const req = releaseAllRequested(ctx);
  if (!req) return { released: 0, left: 0 };
  if (breakerLevel() >= 2) return { released: 0, left: breakerQueue(ctx).length };
  const per = Math.max(1, Math.min(200, Number(settingRaw(ctx, "breaker_release_per_min", "10")) || 10));
  const batch = breakerQueue(ctx).slice(0, per);
  let released = 0;
  for (const q of batch) {
    try {
      const r = await releaseBreakerHold(ctx, { kind: q.kind as SubOrderRef["kind"], id: q.id }, req.by);
      if (r.ok) released++;
    } catch (e) {
      auditRow(ctx, "system", "breaker.queue_release_failed", `${q.kind}:${q.id}`, { error: e instanceof Error ? e.message : String(e) }, { operatorType: "system" });
    }
  }
  const left = breakerQueue(ctx).length;
  if (left === 0) cancelReleaseAll(ctx);
  return { released, left };
}

// ---- the server command's alert (scripts/breaker.ts has no mail key; the jobs process sends it) ------

const SERVER_ALERTS_KEY = "breaker_server_alerts";
export function queueServerAlert(ctx: Ctx, subject: string, body: string, telegramSent: boolean): void {
  let list: { subject: string; body: string; telegramSent: boolean; at: number }[] = [];
  try { list = JSON.parse(stateGet(ctx, SERVER_ALERTS_KEY, "[]")); } catch { list = []; }
  list.push({ subject, body, telegramSent, at: now() });
  stateSet(ctx, SERVER_ALERTS_KEY, JSON.stringify(list.slice(-20)));
  auditRow(ctx, "server", "breaker.server_command", "BREAKER", { subject }, { operatorType: "owner", operatorId: "server" });
}
/** Jobs (breaker-monitor): send what the server command queued. */
export async function flushServerAlerts(ctx: Ctx): Promise<number> {
  let list: { subject: string; body: string; telegramSent: boolean }[] = [];
  try { list = JSON.parse(stateGet(ctx, SERVER_ALERTS_KEY, "[]")); } catch { list = []; }
  if (!list.length) return 0;
  stateSet(ctx, SERVER_ALERTS_KEY, "[]");
  for (const a of list) await emit(ctx, "breaker", { subject: a.subject, body: a.body, destinations: a.telegramSent ? ["email"] : ["telegram", "email"] });
  return list.length;
}

// ---- the old breakers, shown and reset on the same panel (逻辑不变) ----------------------------------

export function legacyBreakers(ctx: Ctx): { usdtPatrol: { tripped: boolean; reason: string; trippedAt: number | null }; superWatchdog: { tripped: boolean; reason: string } } {
  let usdt = { tripped: false, reason: "", trippedAt: null as number | null };
  try {
    const v = JSON.parse(stateGet(ctx, "usdt_patrol", "{}")) as { tripped?: boolean; reason?: string; trippedAt?: number | null };
    usdt = { tripped: !!v.tripped, reason: String(v.reason ?? ""), trippedAt: v.trippedAt ?? null };
  } catch { /* never tripped */ }
  return { usdtPatrol: usdt, superWatchdog: { tripped: stateGet(ctx, "superwatchdog_breaker_tripped", "0") === "1", reason: stateGet(ctx, "superwatchdog_breaker_reason", "") } };
}

// ---- small signals the rules count (bad callbacks, 5xx, failed logins, admin money actions) ---------

export function noteSignal(ctx: Ctx, kind: string, scopeId = "", value = 1, detail = ""): void {
  try {
    sq(ctx).query("INSERT INTO breaker_signals (kind, scope_id, detail, value, created_at) VALUES (?, ?, ?, ?, ?)").run(kind.slice(0, 60), scopeId.slice(0, 200), detail.slice(0, 200), value, now());
  } catch { /* never let a counter break a request */ }
}
/** A short, stable, non-reversible id for a key or a login (never the key itself). */
export const scopeHash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** Status for the panel. */
export function breakerOverview(ctx: Ctx) {
  const g = gateStatus();
  return {
    maintenance: g.maintenance, level: g.breaker.level, reason: g.breaker.reason, by: g.breaker.by, at: g.breaker.at,
    manualEnabled: manualBreakerOn(ctx), autoEnabled: settingRaw(ctx, "breaker_auto_enabled", "0").trim() === "1",
    totpBound: breakerTotpBound(ctx), passphraseSet: passphraseSet(ctx),
    episode: currentEpisode(ctx) ?? lastEpisode(ctx),
    locals: activeLocalBreakers(ctx), legacy: legacyBreakers(ctx),
    queueCount: breakerQueue(ctx).length, releaseAll: releaseAllRequested(ctx),
  };
}
