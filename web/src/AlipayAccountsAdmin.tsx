// 支付宝账号。
// 每个账号一份 APPID / 支付宝公钥 / 应用私钥（只写不读），一键切换当前收款账号。
// 新增、修改、切换都要再输一次所有者密钥（不保存在页面里），服务器会发提醒邮件并记审计。
// 账号自检通过后才能设为当前；改了密钥要重新自检。不会自动轮换账号。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";

type Form = { key: string; name: string; appId: string; alipayPublicKey: string; privateKey: string; gateway: string; dailyLimitYuan: string; notes: string };
const EMPTY: Form = { key: "", name: "", appId: "", alipayPublicKey: "", privateKey: "", gateway: "", dailyLimitYuan: "", notes: "" };

const field = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white";
const msgOf = (reason: string) => reason.replace(/^[a-z_]+: /, "");

export function AlipayAccountsAdmin() {
  const qc = useQueryClient();
  const listQ = useQuery({ queryKey: ["admin-alipay-accounts"], queryFn: () => api.adminListAlipayAccounts({}) });
  const [ownerKey, setOwnerKey] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin-alipay-accounts"] });
  const accounts = listQ.data?.accounts ?? [];
  const current = accounts.find((a) => a.isCurrent);
  // 电脑网站支付（page.pay，2026-10-22）：电脑上付款走支付宝电脑版收银台，同一个账号和回调；默认关
  const settingsQ = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}) });
  const pagePayOn = (settingsQ.data?.settings ?? {})["alipay_page_pay_enabled"] === "1";
  const togglePagePay = async () => {
    const r = await api.adminUpdateSetting({ key: "alipay_page_pay_enabled", value: pagePayOn ? "0" : "1" });
    setMsg(r.ok ? (pagePayOn ? "已关闭电脑网站支付，电脑上也走手机网站支付页" : "已打开电脑网站支付，电脑上付款会打开支付宝电脑版收银台") : r.reason);
    void qc.invalidateQueries({ queryKey: ["admin-paysettings"] });
  };

  const selfTest = async (key: string, name: string) => {
    setBusy(`test:${key}`); setMsg(`「${name}」自检中…`);
    try {
      const r = await api.adminAlipaySelfTest({ instanceKey: key });
      setMsg(`「${name}」自检：${r.reason}`);
    } catch { setMsg("自检失败：网络错误"); }
    setBusy(""); refresh();
  };
  const needKey = () => { if (!ownerKey.trim()) { setMsg("请先在上面输入所有者密钥"); return true; } return false; };
  const switchTo = async (key: string, label: string) => {
    if (needKey()) return;
    if (!window.confirm(key ? `把当前收款账号切换为「${label}」？已经打开付款页的订单仍在原账号确认。` : "停用支付宝？顾客下单时不再看到支付宝。")) return;
    setBusy(`switch:${key}`);
    try {
      const r = await api.adminSwitchAlipayAccount({ confirmKey: ownerKey, instanceKey: key });
      setMsg(r.ok ? (key ? `已切换为「${label}」，提醒邮件已发出` : "支付宝已停用") : msgOf(r.reason));
      if (r.ok) setOwnerKey("");
    } catch { setMsg("切换失败：网络错误"); }
    setBusy(""); refresh();
  };
  const save = async () => {
    if (!form || needKey()) return;
    const limit = form.dailyLimitYuan.trim() ? Number(form.dailyLimitYuan) : 0;
    if (!(limit >= 0) || !Number.isInteger(limit)) { setMsg("每日限额要填整数（元），不填 = 用默认额度"); return; }
    setBusy("save");
    try {
      const r = await api.adminSaveAlipayAccount({ confirmKey: ownerKey, key: form.key, name: form.name, appId: form.appId, alipayPublicKey: form.alipayPublicKey, privateKey: form.privateKey, gateway: form.gateway, dailyLimitYuan: limit, notes: form.notes });
      if (r.ok) {
        setMsg(r.reason.endsWith("needs_self_test") ? "已保存。请点这个账号的「自检」，通过后才能设为当前收款账号。" : "已保存");
        setForm(null); setOwnerKey("");
      } else setMsg(msgOf(r.reason));
    } catch { setMsg("保存失败：网络错误"); }
    setBusy(""); refresh();
  };

  return (
    <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
      <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>支付宝账号（官方接口）</h2>
      <p className="mt-1 text-[11.5px] text-white/50">可以存好几个支付宝账号（公司的、个人的），顾客付款只走「当前收款账号」。新账号要先自检通过才能设为当前；改了密钥要重新自检。新增、修改、切换都要再输一次所有者密钥，每次都会给你发提醒邮件。应用私钥只在这里粘贴，保存后谁都看不到，不要发到聊天里。</p>
      {msg ? <p role="status" aria-live="polite" className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{msg}</p> : null}
      <label className="mt-3 flex items-center gap-2 text-[12px] text-white/75"><input type="checkbox" checked={pagePayOn} onChange={() => void togglePagePay()} className="h-4 w-4" />电脑上付款用支付宝电脑版收银台（需要在支付宝开放平台给这个应用开通「电脑网站支付」；没开通前不要打开）</label>
      <label className="mt-3 block max-w-[360px]"><span className="text-[11px] font-bold text-white/55">所有者密钥（新增、修改、切换时用，不会保存）</span><input aria-label="再次输入所有者密钥" type="password" autoComplete="off" value={ownerKey} onChange={(e) => setOwnerKey(e.target.value)} className={field} /></label>
      <p className="mt-3 text-[12px] text-white/70">当前收款账号：{current ? <b style={{ color: GOLD_HI }}>{current.name}</b> : <b className="text-white/60">无（顾客看不到支付宝）</b>}{current && !current.usable ? <span className="ml-2 text-red-300">（暂时不能收款：{!current.selfTestOk ? "需要重新自检" : !current.enabled || !current.live ? "账号已停用" : "密钥不完整"}）</span> : null}</p>
      <div className="mt-3 space-y-2">
        {accounts.map((a) => (
          <div key={a.key} className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3 text-[12px] text-white/75">
            <div className="flex flex-wrap items-center gap-2">
              <b className="text-[13px] text-white">{a.name}</b>
              {a.isCurrent ? <span className="rounded-full border px-2 py-0.5 text-[10.5px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>当前收款</span> : null}
              <span className="text-white/45">APPID {a.appId || "未填"}</span>
              <span className={a.selfTestOk ? "text-emerald-300" : "text-amber-300"}>{a.selfTestOk ? "自检通过" : a.selfTestStale ? "改过密钥，需重新自检" : a.selfTestAt ? `自检未通过：${a.selfTestReason}` : "还没自检"}</span>
            </div>
            <p className="mt-1 text-white/45">今天还能收 ¥{a.roomLeftYuan.toFixed(2)} / 每日限额 ¥{a.effectiveLimitYuan}{a.dailyLimitYuan ? "" : "（默认）"}{a.privateKeySet ? "" : " · 应用私钥未填"}{a.publicKeySet ? "" : " · 支付宝公钥未填"}{a.notes ? ` · ${a.notes}` : ""}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={!!busy} onClick={() => void selfTest(a.key, a.name)} className="rounded-full border border-white/25 px-3.5 py-1.5 text-[11.5px] font-bold text-white/85 disabled:opacity-50">自检</button>
              {!a.isCurrent ? <button type="button" disabled={!!busy || !a.selfTestOk} title={a.selfTestOk ? "" : "先自检通过"} onClick={() => void switchTo(a.key, a.name)} className="rounded-full px-3.5 py-1.5 text-[11.5px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>设为当前收款账号</button> : null}
              <button type="button" disabled={!!busy} onClick={() => setForm({ key: a.key, name: a.name, appId: a.appId, alipayPublicKey: "", privateKey: "", gateway: a.gateway, dailyLimitYuan: a.dailyLimitYuan ? String(a.dailyLimitYuan) : "", notes: a.notes })} className="rounded-full border border-white/20 px-3.5 py-1.5 text-[11.5px] font-bold text-white/70 disabled:opacity-50">修改</button>
            </div>
          </div>
        ))}
        {accounts.length === 0 && !listQ.isLoading ? <p className="text-[12px] text-white/45">还没有支付宝账号。</p> : null}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={!!busy} onClick={() => setForm({ ...EMPTY })} className="rounded-full border px-4 py-2 text-[12px] font-bold disabled:opacity-50" style={{ borderColor: GOLD, color: GOLD_HI }}>新增支付宝账号</button>
        {current ? <button type="button" disabled={!!busy} onClick={() => void switchTo("", "")} className="rounded-full border border-red-400/40 px-4 py-2 text-[12px] font-bold text-red-200 disabled:opacity-50">停用支付宝</button> : null}
      </div>
      {form ? (
        <div className="mt-3 rounded-[14px] border border-white/15 bg-black/30 p-3">
          <p className="text-[12.5px] font-black text-white/85">{form.key ? `修改「${form.name}」` : "新增支付宝账号"}</p>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <label className="block"><span className="text-[11px] font-bold text-white/55">名称（比如「公司支付宝」）</span><input aria-label="支付宝账号名称" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={field} /></label>
            <label className="block"><span className="text-[11px] font-bold text-white/55">APPID（16 位数字）</span><input aria-label="支付宝 APPID" inputMode="numeric" value={form.appId} onChange={(e) => setForm({ ...form, appId: e.target.value })} className={field} /></label>
            <label className="block md:col-span-2"><span className="text-[11px] font-bold text-white/55">支付宝公钥（开放平台「接口加签方式」里的支付宝公钥，不是应用公钥）</span><textarea aria-label="支付宝公钥" rows={3} value={form.alipayPublicKey} onChange={(e) => setForm({ ...form, alipayPublicKey: e.target.value })} placeholder={form.key ? "不改就留空" : ""} className={field} /></label>
            <label className="block md:col-span-2"><span className="text-[11px] font-bold text-white/55">应用私钥（只写不读）</span><textarea aria-label="支付宝应用私钥" rows={3} autoComplete="off" spellCheck={false} value={form.privateKey} onChange={(e) => setForm({ ...form, privateKey: e.target.value })} placeholder={form.key ? "已保存，不显示；填新的会替换" : "粘贴密钥工具生成的应用私钥"} className={field} /></label>
            <label className="block"><span className="text-[11px] font-bold text-white/55">每日限额（元，不填 = 默认额度）</span><input aria-label="支付宝账号每日限额" inputMode="numeric" value={form.dailyLimitYuan} onChange={(e) => setForm({ ...form, dailyLimitYuan: e.target.value })} placeholder={`默认 ${listQ.data?.defaultLimitYuan ?? 20000}`} className={field} /></label>
            <label className="block"><span className="text-[11px] font-bold text-white/55">网关（一般留空 = 支付宝正式网关）</span><input aria-label="支付宝网关" value={form.gateway} onChange={(e) => setForm({ ...form, gateway: e.target.value })} placeholder="https://openapi.alipay.com/gateway.do" className={field} /></label>
            <label className="block md:col-span-2"><span className="text-[11px] font-bold text-white/55">备注</span><input aria-label="支付宝账号备注" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={field} /></label>
          </div>
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={!!busy} onClick={() => void save()} className="rounded-full px-5 py-2.5 text-[12.5px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存</button>
            <button type="button" onClick={() => setForm(null)} className="rounded-full border border-white/20 px-4 py-2.5 text-[12px] font-bold text-white/70">取消</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
