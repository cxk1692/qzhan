// 查看我的卡：完整卡号、有效期和 CVV 不再写进邮件，
// 顾客在这里用持卡人姓名 + 开卡时的证件号 + 卡号后四位查看。CVV 只显示一次。
import { useState } from "react";
import { api } from "./api";
import { tz } from "./i18n";

type Viewed = { last4: string; cardNumber: string; expiry: string; cvv: string; cvvState: "shown" | "already_shown" | "expired" | "none"; balanceUsd: string; status: string };
const input = "w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]";
const group = (n: string) => n.replace(/(\d{4})(?=\d)/g, "$1 ");

export function CardViewPanel({ t }: { t: (key: string, fallback: string) => string }) {
  const [holder, setHolder] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [last4, setLast4] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [card, setCard] = useState<Viewed | null>(null);

  const view = async () => {
    if (!holder.trim() || !idNumber.trim() || !/^\d{4}$/.test(last4.trim())) { setMsg(t("card.view_fill", "请填写持卡人姓名、证件号和卡号后四位。")); return; }
    setBusy(true); setMsg(""); setCard(null);
    try {
      const r = await api.viewCard({ holderName: holder.trim(), idNumber: idNumber.trim(), last4: last4.trim() });
      if (r.ok && r.card) { setCard(r.card); setIdNumber(""); }
      else setMsg(tz(r.reason.replace(/^[a-z_]+: /, "")));
    } catch { setMsg(t("card.view_network", "网络错误，请稍后再试。")); }
    setBusy(false);
  };
  const cvvLine = (c: Viewed) =>
    c.cvvState === "shown" ? c.cvv
      : c.cvvState === "already_shown" ? t("card.cvv_already_shown", "已经显示过一次，为了安全不再显示。忘了请联系客服。")
      : c.cvvState === "expired" ? t("card.cvv_expired", "开卡超过 7 天，已自动删除。忘了请联系客服。")
      : t("card.cvv_none", "请联系客服获取。");

  return (
    <div className="mt-4 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
      <h2 className="font-display text-[15px] font-black">{t("card.view_tab", "查看我的卡")}</h2>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{t("card.view_desc", "开卡成功的邮件只写卡号后四位。用开卡时填的持卡人姓名和证件号，在这里看完整卡号和有效期。")}</p>
      {card ? (
        <div className="mt-3 rounded-[20px] border-2 border-[#e6d29a] bg-[#fdf8ea] p-4 text-[13px] text-[#3d3216]">
          <p className="font-bold">{t("card.view_number", "卡号")}</p>
          <p className="font-display mt-0.5 select-all text-[18px] font-black tracking-[0.08em]">{card.cardNumber ? group(card.cardNumber) : `•••• ${card.last4}`}</p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div><p className="font-bold">{t("card.view_expiry", "有效期")}</p><p className="mt-0.5 select-all text-[15px] font-black">{card.expiry || "—"}</p></div>
            <div><p className="font-bold">CVV</p><p className={card.cvvState === "shown" ? "mt-0.5 select-all text-[15px] font-black" : "mt-0.5 text-[12px] leading-relaxed"}>{cvvLine(card)}</p></div>
          </div>
          {card.cvvState === "shown" ? <p className="mt-3 rounded-[14px] bg-[#fff1c7] p-2.5 text-[12px] font-bold">{t("card.cvv_once", "CVV 只显示这一次，离开这个页面就看不到了，请马上妥善保存。")}</p> : null}
          <p className="mt-3 text-[12px] text-[#6b5518]">{t("card.view_balance", "余额")} ${card.balanceUsd} · {card.status === "active" ? t("card.view_active", "正常") : card.status}</p>
          <p className="mt-2 text-[11.5px] text-[#6b5518]">{t("card.view_safety", "卡信息等同现金，请勿转发或截图给他人。我们不会主动向你索要卡信息。")}</p>
          <button type="button" onClick={() => setCard(null)} className="mt-3 rounded-full border-2 border-[#d9c48a] px-4 py-2 text-[12px] font-bold">{t("card.view_hide", "隐藏卡信息")}</button>
        </div>
      ) : (
        <div className="mt-3 space-y-2.5">
          <label className="block"><span className="sr-only">{t("card.holder_label", "持卡人姓名")}</span><input aria-label={t("card.holder_label", "持卡人姓名")} value={holder} onChange={(e) => setHolder(e.target.value)} placeholder={t("card.holder_label", "持卡人姓名")} className={input} /></label>
          <label className="block"><span className="sr-only">{t("card.id_label", "证件号码")}</span><input aria-label={t("card.id_label", "证件号码")} type="password" autoComplete="off" value={idNumber} onChange={(e) => setIdNumber(e.target.value)} placeholder={t("card.view_id_placeholder", "开卡时填的证件号码")} className={input} /></label>
          <label className="block"><span className="sr-only">{t("card.view_last4", "卡号后四位")}</span><input aria-label={t("card.view_last4", "卡号后四位")} inputMode="numeric" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))} placeholder={t("card.view_last4_placeholder", "卡号后四位（开卡邮件里有）")} className={input} /></label>
          <button type="button" disabled={busy} onClick={() => void view()} className="jelly-press font-display mt-1 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d] disabled:opacity-50">{busy ? t("card.view_busy", "正在查询…") : t("card.view_btn", "查看卡信息")}</button>
          {msg ? <p className="text-[13px] font-semibold text-[#b91c1c]">{msg}</p> : null}
        </div>
      )}
    </div>
  );
}
