// 后台「店铺设置 › 商品分享」（2026-10-28，docs/refactor/phase5-share.md）：总开关 + 海报底部一句话（中 / 英）。
// 改设置走通用的 adminUpdateSetting（设置登记表里的 share_enabled / share_poster_footer / share_poster_footer_en）。
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { siteWord } from "./brand";
import { Badge, Button, ConfirmDialog, Field, MoreSettings, Panel, PanelHead, Skeleton, Toggle } from "./admin/ui";

export function ShareAdmin() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-share"], queryFn: () => api.adminShareSettings({}) });
  const d = q.data;
  const [footer, setFooter] = useState("");
  const [footerEn, setFooterEn] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  useEffect(() => { if (d?.ok) { setFooter(d.footer); setFooterEn(d.footerEn); } }, [d?.ok, d?.footer, d?.footerEn]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-share"] }); void qc.invalidateQueries({ queryKey: ["storefront"], refetchType: "all" }); };
  const flip = async () => {
    if (!d) return;
    setBusy(true);
    try { const r = await api.adminUpdateSetting({ key: "share_enabled", value: d.enabled ? "0" : "1" }); setMsg(r.ok ? "开关已改" : r.reason); }
    finally { setBusy(false); refresh(); }
  };
  const saveFooters = async () => {
    setBusy(true);
    try {
      const a = await api.adminUpdateSetting({ key: "share_poster_footer", value: footer.trim() });
      const b = a.ok ? await api.adminUpdateSetting({ key: "share_poster_footer_en", value: footerEn.trim() }) : a;
      setMsg(a.ok && b.ok ? "已保存" : (a.ok ? b : a).reason);
    } finally { setBusy(false); refresh(); }
  };
  // 后台重整第 7 步：换成后台组件的样子（开关是 Toggle，确认用后台的确认框）
  return (
    <div className="adm-orders">
      <div className="adm-prod-head"><h1>商品分享</h1></div>
      <p className="adm-orders-hint">商品页的「分享」按钮：复制链接、生成带二维码的海报、发到 Telegram。链接发到 Telegram / Discord / X 等会显示商品卡片。只放公开信息（商品图、名称、最低价、站名）。</p>
      {q.isPending ? <Skeleton lines={3} /> : null}
      {d && !d.ok ? <p role="alert" className="adm-prod-msg">{d.reason}</p> : null}
      {d?.ok ? (
        <>
          <Panel aria-label="商品分享开关">
            <div className="adm-pay-top">
              <div className="adm-pay-title"><b>商品页的「分享」按钮</b>{d.enabled ? <Badge tone="ok">开着</Badge> : <Badge>关着</Badge>}</div>
              <Toggle checked={d.enabled} disabled={busy} label="商品分享" onChange={() => setAsk(true)} />
            </div>
            <p className="adm-pay-about">关着时商品页没有分享按钮，网站和以前一样。</p>
          </Panel>
          <Panel aria-label="海报底部一句话">
            <PanelHead title="海报底部一句话" />
            <div className="adm-inst-form">
              <Field label="中文（1–30 个字）">{(id) => <input id={id} className="adm-input" aria-label="海报底部一句话（中文）" value={footer} maxLength={30} onChange={(e) => setFooter(e.target.value)} />}</Field>
              <Field label="英文（顾客用英文时显示，1–60 个字符）">{(id) => <input id={id} className="adm-input" aria-label="海报底部一句话（英文）" value={footerEn} maxLength={60} onChange={(e) => setFooterEn(e.target.value)} />}</Field>
            </div>
            <div className="adm-pay-actions"><Button kind="primary" disabled={busy || !footer.trim() || !footerEn.trim()} onClick={() => void saveFooters()}>保存</Button></div>
          </Panel>
          <MoreSettings title="分享出去的链接带谁的编号">
            <p className="adm-pay-about">合作分站上分享：用合作伙伴的域名，订单归合作伙伴，不带推广编号。</p>
            <p className="adm-pay-about">{siteWord()}：已登录的推广员分享时自动带他的推广编号（{d.referralEnabled ? "推广员功能开着" : "推广员功能现在关着，所以不会带"}）；其他人分享的是普通链接。</p>
            <p className="adm-pay-about">微信里直接贴网址不显示卡片，主推海报。Telegram 会缓存卡片，商品图换了以后可以发给 @WebpageBot 刷新。</p>
          </MoreSettings>
        </>
      ) : null}
      {msg ? <p role="status" className="adm-prod-msg" data-ok={msg.startsWith("已") || msg.startsWith("开关") ? "true" : "false"}>{msg}</p> : null}
      <ConfirmDialog open={ask && !!d?.ok} title={d?.enabled ? "关掉商品分享" : "打开商品分享"} consequence={d?.enabled ? "商品页的「分享」按钮马上消失。" : "顾客马上能在商品页看到「分享」按钮：复制链接、生成海报。"} reversible confirmLabel={d?.enabled ? "关掉" : "打开"} busy={busy} onCancel={() => setAsk(false)} onConfirm={() => { setAsk(false); void flip(); }} />
    </div>
  );
}
