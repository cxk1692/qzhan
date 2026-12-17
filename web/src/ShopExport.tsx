// 导出全部数据 (B 端清单第 2b 步): the owner downloads the whole shop as one ZIP (a CSV per table and one JSON).
// The server asks for a fresh authenticator code first (step-up) and logs every export.
import { useState } from "react";
import { api } from "./api";
import { Button, Panel, PanelHead } from "./admin/ui";

export function ShopExport() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const run = async () => {
    setBusy(true); setMsg("正在打包，数据多的话要几十秒…");
    try {
      const r = await api.adminExportShopData({});
      if (!r.ok) { setMsg(`没有导出：${r.reason}`); return; }
      const bytes = Uint8Array.from(atob(r.dataBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url; a.download = r.fileName; a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      const n = Object.entries(r.counts).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`).join("，");
      setMsg(`已下载 ${r.fileName}${n ? `（${n}）` : ""}`);
    } catch {
      setMsg("网络不太好，请稍后再试");
    } finally {
      setBusy(false);
    }
  };
  // 后台重整第 7 步：自己一页（安全 › 数据导出），换成后台组件的样子
  return (
    <Panel aria-label="导出全部数据">
      <PanelHead title="导出全部数据" />
      <p className="adm-pay-about">订单、商品、卡密、合作伙伴、批发商、优惠券、法律文书和设置，打包成一个 ZIP：每张表一个 CSV（Excel 能打开），另附一份 JSON。
        卡密是解密后的明文，请妥善保管。只有店主能导出，要再输一次验证器的码；每次导出都记在操作记录里。</p>
      <div className="adm-pay-actions"><Button kind="primary" disabled={busy} onClick={() => void run()}>{busy ? "正在导出…" : "导出全部数据"}</Button></div>
      {msg ? <p aria-live="polite" className="adm-prod-msg" data-ok={msg.startsWith("没有") || msg.startsWith("网络") ? "false" : "true"}>{msg}</p> : null}
    </Panel>
  );
}
