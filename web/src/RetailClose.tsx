// 停止零售 (B 端清单第 0 步): aiqq.io stops taking new orders — main site and agents' sites — on the day the hosted
// version opens. A closing date first puts a banner on the storefront; switching it off for good refuses every new
// order, cart, GPT top-up, card application / recharge, wholesale order, agent application and promoter sign-up.
// Order lookups, delivery, after-sales, payment callbacks and the admin keep working.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { isHostedShop } from "./brand";
import { tf, tz } from "./i18n";

const DEFAULT_NOTICE = "本站已停止零售，不再接新订单。已有订单照常查询、发货和售后。";

/** the storefront banner: the coming date, or the closed notice. On a computer the top bar is fixed, so the banner
 *  sits at the bottom of the window instead; on a phone it is the first line of the page. */
export function RetailBanner({ settings, desktop = false }: { settings: Record<string, string>; desktop?: boolean }) {
  const closed = settings.retail_closed === "1";
  const date = (settings.retail_closing_at ?? "").trim();
  if (!closed && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [, m, d] = date.split("-");
  const text = closed ? ((settings.retail_closed_notice ?? "").trim() || tz(DEFAULT_NOTICE)) : tf("本站将于 {0} 月 {1} 日停止零售，之前的订单照常发货和售后。", Number(m), Number(d));
  // Q站 官网 (2026-11-03): on aiqq.io the banner points at what comes next
  const more = isHostedShop() ? null : <> <a href="#/qzhan" className="underline" style={{ color: "#6b4e00" }}>{tz("了解 Q站：开你自己的店 →")}</a></>;
  return <div role="status" className={`${desktop ? "fixed inset-x-0 bottom-0 z-40 " : ""}px-4 py-2 text-center text-[12.5px] font-bold leading-snug`} style={{ background: "#fff4cc", color: "#1c1c1a" }}>{text}{more}</div>;
}

/** 后台 › 账号和密钥: the date, the notice and the switch (the switch needs a fresh authenticator code) */
export function RetailCloseCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}) });
  const s: Record<string, string> = (q.data?.settings as Record<string, string> | undefined) ?? {};
  const [date, setDate] = useState("");
  const [notice, setNotice] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => { setDate(s.retail_closing_at ?? ""); setNotice(s.retail_closed_notice ?? ""); }, [s.retail_closing_at, s.retail_closed_notice]);
  const closed = s.retail_closed === "1";
  const save = async (key: string, value: string, done: string) => {
    setMsg("正在保存…");
    const r = await api.adminUpdateSetting({ key, value }).catch(() => null);
    setMsg(r?.ok ? done : `没有保存：${r?.reason ?? "网络错误"}`);
    if (r?.ok) void qc.invalidateQueries({ queryKey: ["admin-paysettings"] });
  };
  return (
    <section className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
      <h2 className="font-display text-[15px] font-black text-white">停止零售</h2>
      <p className="mt-1.5 text-[12px] leading-relaxed text-white/60">先填停止日期：前台和合作分站顶部出现「本站将于 X 月 X 日停止零售」，照常接单。到那天再点「现在停止零售」：
        所有新订单、购物车、GPT 代充、开卡和充值、批发下单、合作申请、推广员注册都被拒绝；查单、发货、售后、已下单的付款和后台照常。</p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="block"><span className="text-[11px] font-bold text-white/55">停止日期</span><input aria-label="停止零售日期" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 block rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white" /></label>
        <button type="button" onClick={() => void save("retail_closing_at", date, date ? "日期已保存，前台已显示公告" : "日期已清空")} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white">保存日期</button>
      </div>
      <label className="mt-3 block"><span className="text-[11px] font-bold text-white/55">停止后的公告（不填用默认）</span>
        <input aria-label="停止零售公告" value={notice} onChange={(e) => setNotice(e.target.value)} placeholder={DEFAULT_NOTICE} className="mt-1 block w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white" /></label>
      <button type="button" onClick={() => void save("retail_closed_notice", notice.trim(), "公告已保存")} className="mt-2 rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white">保存公告</button>
      <div className="mt-4 border-t border-white/10 pt-3">
        <p className="text-[12.5px] font-bold text-white">现在：{closed ? <span className="text-[#ff8a80]">已停止零售</span> : <span className="text-[#7ee2a8]">照常零售</span>}</p>
        <button type="button" onClick={() => { if (closed || window.confirm("确定现在停止零售？所有新订单入口会立刻关闭。")) void save("retail_closed", closed ? "0" : "1", closed ? "已恢复零售" : "已停止零售"); }} className={`mt-2 rounded-full px-5 py-2.5 text-[12.5px] font-black ${closed ? "border border-white/20 text-white" : "bg-[#ff8a80] text-black"}`}>{closed ? "恢复零售" : "现在停止零售"}</button>
      </div>
      {msg ? <p aria-live="polite" className="mt-2 text-[12px] text-white/70">{msg}</p> : null}
    </section>
  );
}
