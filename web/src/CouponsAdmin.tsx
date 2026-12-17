// 后台「优惠券」页（2026-10-27 重做；2026-11-03 第 7 步换成后台组件：券列表在上，新建表单点按钮才打开）。
// 保存失败一定有一句话说明原因（填错的字段、服务端拒绝、网络错误都显示在保存按钮旁边）。
// 日期按北京时间：生效日期从当天 0 点起，失效日期到当天 23:59 止（最后一天也能用）。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { Badge, Button, ConfirmDialog, EmptyState, Field, MoreSettings, Panel, PanelHead, Skeleton, Toggle } from "./admin/ui";


type CouponType = "amount_off" | "threshold_off" | "full_free";
type CouponForm = { id: number; code: string; name: string; couponType: CouponType; discountYuan: string; minSpendYuan: string; specId: string; maxUses: string; perEmailMax: string; boundEmails: string; validFrom: string; validTo: string; enabled: number };
const EMPTY_FORM: CouponForm = { id: 0, code: "", name: "", couponType: "amount_off", discountYuan: "", minSpendYuan: "", specId: "", maxUses: "", perEmailMax: "", boundEmails: "", validFrom: "", validTo: "", enabled: 1 };

const STATE_LABEL: Record<string, [string, "ok" | "warn" | "bad" | "plain"]> = {
  usable: ["能用", "ok"],
  disabled: ["已停用", "plain"],
  not_started: ["还没开始", "warn"],
  expired: ["已过期", "bad"],
  used_up: ["已用完", "bad"],
};

/** 服务端的原因「code: 说明」只显示说明。 */
function plainReason(reason: string): string {
  if (reason.includes("requires scope")) return "当前登录没有改优惠券的权限（需要 settings:write）。";
  if (reason.includes("invalid API key") || reason.startsWith("not_logged_in")) return "登录已过期，请重新登录后再保存。";
  const i = reason.indexOf(": ");
  if (i >= 0 && reason.slice(i + 2).trim()) return reason.slice(i + 2).trim();
  return reason ? `保存失败：${reason}` : "保存失败，服务端没有说原因。";
}
function requestError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  if (/fetch|network|Failed/i.test(msg)) return "保存失败：网络连接不上，请检查网络后再点一次。";
  return `保存失败：服务端没收下这次提交（${msg || "未知原因"}），请检查各个格子后再试。`;
}
/** 浏览器这一侧先查一遍，空着或填错的格子直接告诉老板。 */
function checkForm(f: CouponForm): string {
  if (!f.code.trim()) return "请填写券码。";
  if (/\s/.test(f.code.trim())) return "券码里不能有空格。";
  const num = (v: string, label: string): string => {
    if (v.trim() === "") return "";
    const n = Number(v);
    if (!Number.isFinite(n)) return `${label}要填数字。`;
    if (n < 0) return `${label}不能是负数。`;
    if (!Number.isInteger(n)) return `${label}要填整数（元）。`;
    return "";
  };
  const bad = num(f.discountYuan, "优惠金额") || num(f.minSpendYuan, "使用门槛") || num(f.maxUses, "总可用次数") || num(f.perEmailMax, "每邮箱可用次数");
  if (bad) return bad;
  if (f.couponType !== "full_free" && !(Number(f.discountYuan) > 0)) return "请填写优惠金额（要大于 0；只有「大额全免」可以不填）。";
  if (f.validFrom && f.validTo && f.validFrom > f.validTo) return "生效日期不能晚于失效日期。";
  return "";
}

export function CouponsAdmin() {
  const qc = useQueryClient();
  const couponsQ = useQuery({ queryKey: ["admin-coupons"], queryFn: () => api.adminListCoupons({}) });
  const [form, setForm] = useState<CouponForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formMsg, setFormMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<{ id: number; code: string } | null>(null);
  const [listMsg, setListMsg] = useState("");
  const specs = couponsQ.data?.specs ?? [];
  const specName = (id: number | null) => { const s = specs.find((x) => x.id === id); return s ? `${s.brandName} · ${s.name}` : `#${id}`; };
  const set = (patch: Partial<CouponForm>) => { setForm({ ...form, ...patch }); setFormMsg(null); };

  const save = async () => {
    const bad = checkForm(form);
    if (bad) { setFormMsg({ ok: false, text: bad }); return; }
    setSaving(true); setFormMsg(null);
    try {
      const r = await api.adminUpsertCoupon({
        id: form.id || undefined, code: form.code.trim(), name: form.name.trim(), couponType: form.couponType,
        discountYuan: form.discountYuan.trim() || 0, minSpendYuan: form.minSpendYuan.trim() || 0,
        specId: form.specId || null, maxUses: form.maxUses.trim() || 0, perEmailMax: form.perEmailMax.trim() || 0,
        boundEmails: form.boundEmails.split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean),
        validFrom: form.validFrom || null, validTo: form.validTo || null, enabled: form.enabled,
      });
      if (!r.ok) { setFormMsg({ ok: false, text: plainReason(r.reason) }); return; }
      const code = form.code.trim();
      setFormMsg({ ok: true, text: `优惠券 ${code} 已${form.id ? "保存" : "建好"}${r.warning ? `。注意：${r.warning}` : "，顾客现在就能用"}。` });
      setForm(EMPTY_FORM); setOpen(false); // 建好 / 改好就收起表单，下面卡片上能看到
      await qc.invalidateQueries({ queryKey: ["admin-coupons"] });
    } catch (e) {
      setFormMsg({ ok: false, text: requestError(e) });
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (c: NonNullable<typeof couponsQ.data>["coupons"][number]) => {
    try {
      const r = await api.adminUpsertCoupon({ id: c.id, code: c.code, name: c.name, couponType: c.couponType, discountYuan: c.discountYuan, minSpendYuan: c.minSpendYuan, specId: c.specId, maxUses: c.maxUses, perEmailMax: c.perEmailMax, boundEmails: c.boundEmails, validFrom: c.validFrom, validTo: c.validTo, enabled: c.enabled ? 0 : 1 });
      setListMsg(r.ok ? `券 ${c.code} 已${c.enabled ? "停用" : "启用"}` : plainReason(r.reason));
    } catch (e) { setListMsg(requestError(e)); }
    qc.invalidateQueries({ queryKey: ["admin-coupons"] });
  };
  const remove = async (c: { id: number; code: string }) => {
    try {
      const r = await api.adminDeleteCoupon({ couponId: c.id });
      setListMsg(r.ok ? `券 ${c.code} 已删除` : plainReason(r.reason));
    } catch (e) { setListMsg(requestError(e)); }
    qc.invalidateQueries({ queryKey: ["admin-coupons"] });
  };

  // 后台重整第 7 步：换成后台组件的样子；券列表在上，「新建优惠券」按钮打开表单，使用记录收进「更多」；删除前先确认
  const opened = open || form.id > 0;
  const startEdit = (c: NonNullable<typeof couponsQ.data>["coupons"][number]) => { setOpen(true); setForm({ id: c.id, code: c.code, name: c.name, couponType: c.couponType as CouponType, discountYuan: String(c.discountYuan), minSpendYuan: c.minSpendYuan ? String(c.minSpendYuan) : "", specId: c.specId ? String(c.specId) : "", maxUses: c.maxUses > 0 && c.maxUses !== 9999 ? String(c.maxUses) : "", perEmailMax: c.perEmailMax ? String(c.perEmailMax) : "", boundEmails: c.boundEmails.join(", "), validFrom: c.validFromDate, validTo: c.validToDate, enabled: c.enabled }); setFormMsg(null); window.scrollTo({ top: 0, behavior: "smooth" });  };
  return (
    <div className="adm-orders">
      <div className="adm-prod-head"><h1>优惠券</h1>{opened || !(couponsQ.data?.coupons ?? []).length ? null : <Button kind="primary" onClick={() => { setForm(EMPTY_FORM); setFormMsg(null); setOpen(true); }}>新建优惠券</Button>}</div>
      <p className="adm-orders-hint">日期都按北京时间：失效日期那一天整天都能用。绑定邮箱的券只有订单邮箱在名单里才能用；用过的券删不掉，可以停用。</p>

      {opened ? (
        <Panel aria-label={form.id ? `改优惠券 ${form.code}` : "新建优惠券"}>
          <PanelHead title={form.id ? `改优惠券 ${form.code}` : "新建优惠券"} />
          <div className="adm-inst-form">
            <Field label="券码（顾客输入时不分大小写）">{(id) => <input id={id} className="adm-input" aria-label="优惠券码" value={form.code} onChange={(e) => set({ code: e.target.value })} placeholder="如 VIP10" />}</Field>
            <Field label="名字（不填就用券码）">{(id) => <input id={id} className="adm-input" aria-label="优惠券名称" value={form.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
            <Field label="怎么优惠">{(id) => <select id={id} className="adm-input" aria-label="优惠券类型" value={form.couponType} onChange={(e) => set({ couponType: e.target.value as CouponType })}><option value="amount_off">直减（无门槛减固定额）</option><option value="threshold_off">满减（满门槛减固定额）</option><option value="full_free">大额全免（满门槛全额免单）</option></select>}</Field>
            <Field label="减多少 ¥（整数；全免不用填）">{(id) => <input id={id} className="adm-input" aria-label="优惠金额" inputMode="numeric" value={form.discountYuan} onChange={(e) => set({ discountYuan: e.target.value })} placeholder="如 10" />}</Field>
            <Field label="满多少能用 ¥（不填就没门槛）">{(id) => <input id={id} className="adm-input" aria-label="优惠券门槛" inputMode="numeric" value={form.minSpendYuan} onChange={(e) => set({ minSpendYuan: e.target.value })} placeholder="0" />}</Field>
            <Field label="只能用于哪个商品">{(id) => <select id={id} className="adm-input" aria-label="优惠券限定规格" value={form.specId} onChange={(e) => set({ specId: e.target.value })}><option value="">全部商品都能用</option>{specs.map((s) => <option key={s.id} value={String(s.id)}>{s.brandName} · {s.name}（#{s.id}）</option>)}{form.specId && !specs.some((s) => String(s.id) === form.specId) ? <option value={form.specId}>#{form.specId}</option> : null}</select>}</Field>
            <Field label="生效日期（不填马上能用）">{(id) => <input id={id} className="adm-input" aria-label="优惠券生效时间" type="date" value={form.validFrom} onChange={(e) => set({ validFrom: e.target.value })} />}</Field>
            <Field label="失效日期（含当天；不填长期）">{(id) => <input id={id} className="adm-input" aria-label="优惠券失效时间" type="date" value={form.validTo} onChange={(e) => set({ validTo: e.target.value })} />}</Field>
          </div>
          <MoreSettings title="次数、邮箱名单、启用">
            <div className="adm-inst-form">
              <Field label="一共能用几次（不填不限）">{(id) => <input id={id} className="adm-input" aria-label="优惠券总次数" inputMode="numeric" value={form.maxUses} onChange={(e) => set({ maxUses: e.target.value })} placeholder="不限" />}</Field>
              <Field label="每个邮箱能用几次（不填不限）">{(id) => <input id={id} className="adm-input" aria-label="优惠券每邮箱次数" inputMode="numeric" value={form.perEmailMax} onChange={(e) => set({ perEmailMax: e.target.value })} placeholder="不限" />}</Field>
              <Field label="启用">{(id) => <select id={id} className="adm-input" aria-label="优惠券启用" value={form.enabled} onChange={(e) => set({ enabled: Number(e.target.value) })}><option value={1}>启用</option><option value={0}>先停用</option></select>}</Field>
            </div>
            <Field label="只给这些邮箱用（逗号分开；不填谁都能用）">{(id) => <input id={id} className="adm-input" aria-label="优惠券绑定邮箱" value={form.boundEmails} onChange={(e) => set({ boundEmails: e.target.value })} placeholder="如 vip@example.com, friend@example.com" />}</Field>
          </MoreSettings>
          <div className="adm-pay-actions">
            <Button kind="primary" disabled={saving} onClick={() => void save()}>{saving ? "正在保存…" : form.id ? "保存" : "建好这张券"}</Button>
            <Button kind="text" onClick={() => { setForm(EMPTY_FORM); setFormMsg(null); setOpen(false); }}>{form.id ? "不改了" : "先不建"}</Button>
          </div>
          {formMsg ? <p role={formMsg.ok ? "status" : "alert"} aria-live="polite" className="adm-prod-msg" data-ok={formMsg.ok ? "true" : "false"}>{formMsg.text}</p> : null}
        </Panel>
      ) : formMsg?.ok ? <p role="status" className="adm-prod-msg" data-ok="true">{formMsg.text}</p> : null}

      {listMsg ? <p role="status" className="adm-prod-msg" data-ok={/已/.test(listMsg) ? "true" : "false"}>{listMsg}</p> : null}
      {couponsQ.isError ? <p role="alert" className="adm-prod-msg">券列表没加载出来：{couponsQ.error instanceof Error ? couponsQ.error.message : "未知原因"}</p> : null}
      {couponsQ.data && !couponsQ.data.ok ? <p role="alert" className="adm-prod-msg">{plainReason(couponsQ.data.reason)}</p> : null}
      {couponsQ.isPending ? <Skeleton lines={3} tall /> : (couponsQ.data?.coupons ?? []).length ? <div className="adm-pay-cards">
        {(couponsQ.data?.coupons ?? []).map((c) => {
          const [stateText, tone] = STATE_LABEL[c.state] ?? STATE_LABEL.usable!;
          return (
            <Panel key={c.id} className="adm-pay-card" aria-label={`优惠券 ${c.code}`}>
              <div className="adm-pay-top">
                <div className="adm-pay-title"><b className="adm-fig">{c.code}</b><Badge tone={tone}>{stateText}</Badge></div>
                <Toggle checked={!!c.enabled} label={`${c.code} 启用`} onChange={() => void toggle(c)} />
              </div>
              {c.name && c.name !== c.code ? <p className="adm-pay-about">{c.name}</p> : null}
              <p className="adm-pay-about">{c.couponType === "full_free" ? (c.minSpendYuan > 0 ? `满 ¥${c.minSpendYuan} 全额免单` : "全额免单") : c.minSpendYuan > 0 ? `满 ¥${c.minSpendYuan} 减 ¥${c.discountYuan}` : `减 ¥${c.discountYuan}（没有门槛）`} · 已用 {c.usedCount}/{c.maxUses > 0 ? c.maxUses : "不限"} · 每邮箱 {c.perEmailMax || "不限"} · 使用记录 {c.redemptionCount} 条{c.boundEmails.length ? ` · 绑定邮箱：${c.boundEmails.join("、")}` : ""}</p>
              <p className="adm-field-hint">有效期：{c.validFromText || "马上"} ~ {c.validToText || "长期"} · {c.specId ? `只能用于 ${specName(c.specId)}` : "全部商品"}</p>
              <div className="adm-pay-actions">
                <Button kind="outline" size="sm" onClick={() => startEdit(c)}>改</Button>
                <Button kind="danger" size="sm" disabled={c.redemptionCount > 0} title={c.redemptionCount > 0 ? "用过的券删不掉，可以停用" : undefined} onClick={() => setDeleting(c)}>删除</Button>
              </div>
            </Panel>
          );
        })}
      </div> : <EmptyState text="还没有优惠券。新建一张，顾客下单时输入券码就能用。" action={opened ? undefined : { label: "新建优惠券", onClick: () => { setForm(EMPTY_FORM); setFormMsg(null); setOpen(true); } }} />}

      <MoreSettings title={`使用记录（${(couponsQ.data?.redemptions ?? []).length} 条）`}>
        {(couponsQ.data?.redemptions ?? []).length ? <ul className="adm-audit-list">{(couponsQ.data?.redemptions ?? []).map((r) => (
          <li key={r.id} className="adm-audit-row"><div className="adm-audit-main"><b>{r.couponCode} · 优惠 ¥{r.discountYuan}</b><span>订单 {r.orderId} · {r.email || "—"} · {new Date(r.createdAt).toLocaleString()}</span></div></li>
        ))}</ul> : <p className="adm-field-hint">还没人用过，顾客用券下单后会出现在这里。</p>}
      </MoreSettings>
      <ConfirmDialog open={!!deleting} title="删除这张优惠券" consequence={deleting ? `券码 ${deleting.code}\n删除后顾客再输这个券码就用不了了。` : ""} reversible={false} confirmLabel="删除" danger onCancel={() => setDeleting(null)} onConfirm={() => { const c = deleting; setDeleting(null); if (c) void remove(c); }} />
    </div>
  );
}
