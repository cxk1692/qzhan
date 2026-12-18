// 单店版搬家: upload the ZIP that a Q站-hosted shop's 「导出全部数据」 made (or the 全部数据.json in it). First the server only looks
// (what will come over, what won't), then 「开始搬」 writes it all in one go after a fresh authenticator code (server/src/modules/shop_import.ts).
import { useState } from "react";
import { api } from "./api";
import { Button, Panel, PanelHead } from "./admin/ui";

/** 单店版 takes a 64 MB body for this one upload (server.ts IMPORT_MAX_BODY_BYTES) and base64 adds a third */
const MAX_BYTES = 45 * 1024 * 1024;
type Plan = { shop: string; exportedAt: string; counts: Record<string, number>; settings: number; warnings: string[] };

const why = (reason: string) => {
  const code = reason.split(":")[0];
  if (code === "step_up_required") return "要先输验证器的 6 位数确认是你本人";
  return reason.includes(":") ? reason.slice(reason.indexOf(":") + 1).trim() : reason;
};

export function ShopImport() {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState(false);

  const pick = async (f: File | undefined) => {
    setPlan(null); setMsg(""); setFile(null); setDone(false);
    if (!f) return;
    if (f.size > MAX_BYTES) { setMsg("文件超过 45 MB，这一版还搬不了这么大的店。请到项目主页告诉我们"); return; }
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const data = btoa(bin);
    setFile({ name: f.name, data });
    setBusy(true); setMsg("正在看文件里有什么…");
    try {
      const r = await api.adminImportShopPack({ fileBase64: data, dryRun: true });
      if (!r.ok) { setMsg(`搬不了：${why(r.reason)}`); return; }
      setPlan(r.plan); setMsg("");
    } catch {
      setMsg("网络不太好，请稍后再试");
    } finally {
      setBusy(false);
    }
  };
  const go = async () => {
    if (!file) return;
    setBusy(true); setMsg("正在搬，东西多的话要几十秒…");
    try {
      const r = await api.adminImportShopPack({ fileBase64: file.data, dryRun: false });
      if (!r.ok) { setMsg(`没有搬成：${why(r.reason)}`); return; }
      setDone(true);
      setMsg("搬好了。下面这几件事要你自己做一下，做完就能开张。");
    } catch {
      setMsg("网络不太好，请稍后再试");
    } finally {
      setBusy(false);
    }
  };
  const counts = plan ? Object.entries(plan.counts).filter(([, v]) => v > 0) : [];
  return (
    <Panel aria-label="从 Q站 托管店搬来">
      <PanelHead title="从 Q站 托管店搬来" />
      <p className="adm-pay-about">在原来的托管店后台「更多功能 › 安全 › 数据导出」点「导出全部数据」，把下载的 ZIP 传到这里。商品、卡密、订单、优惠券、合作伙伴和店铺资料会一次搬过来。
        只能搬进一家新装好、还没有商品和订单的店。先看一遍要搬什么，确认了再点「开始搬」，要再输一次验证器的码。</p>
      <div className="adm-pay-actions">
        <label className="adm-btn-ghost jelly-press" style={{ cursor: busy ? "default" : "pointer" }}>
          {file ? `换一个文件（现在是 ${file.name}）` : "选择导出的 ZIP"}
          <input type="file" accept=".zip,.json,application/zip,application/json" disabled={busy} style={{ display: "none" }} onChange={(e) => void pick(e.target.files?.[0])} />
        </label>
      </div>
      {plan ? (
        <div className="adm-prod-muted" aria-live="polite">
          <p><b>{plan.shop || "原来的店"}</b>{plan.exportedAt ? `，导出时间 ${plan.exportedAt.slice(0, 16).replace("T", " ")}（UTC）` : ""}：</p>
          <p>{counts.length ? counts.map(([k, v]) => `${k} ${v}`).join("，") : "里面没有数据"}{plan.settings ? `，店铺设置 ${plan.settings} 项` : ""}。</p>
          {plan.warnings.length ? <ul style={{ margin: "8px 0 0 18px", listStyle: "disc" }}>{plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
        </div>
      ) : null}
      {plan && !done ? <div className="adm-pay-actions"><Button kind="primary" disabled={busy || !counts.length} onClick={() => void go()}>{busy ? "正在搬…" : "开始搬"}</Button></div> : null}
      {msg ? <p aria-live="polite" className="adm-prod-msg" data-ok={msg.startsWith("搬不了") || msg.startsWith("没有") || msg.startsWith("网络") || msg.startsWith("文件") ? "false" : "true"}>{msg}</p> : null}
    </Panel>
  );
}

type FakaPlan = { from: string; counts: Record<string, number>; warnings: string[] };
/** 搬家 from 异次元发卡 / 独角数卡 Next: a backup of their database (server/src/modules/faka_import.ts), looked at first, then written */
export function FakaImport() {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [plan, setPlan] = useState<FakaPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState(false);
  const pick = async (f: File | undefined) => {
    setPlan(null); setMsg(""); setFile(null); setDone(false);
    if (!f) return;
    if (f.size > MAX_BYTES) { setMsg("文件超过 45 MB。备份里订单太多的话，只导出商品、分类和卡密这 3 张表再传（异次元是 acg_commodity、acg_category、acg_card）"); return; }
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const data = btoa(bin);
    setFile({ name: f.name, data });
    setBusy(true); setMsg("正在看备份里有什么…");
    try {
      const r = await api.adminImportFakaBackup({ fileBase64: data, dryRun: true });
      if (r.plan.from) setPlan(r.plan);
      if (!r.ok) { setMsg(`搬不了：${why(r.reason)}`); return; }
      setMsg("");
    } catch {
      setMsg("网络不太好，请稍后再试");
    } finally {
      setBusy(false);
    }
  };
  const go = async () => {
    if (!file) return;
    setBusy(true); setMsg("正在搬，商品和卡密多的话要一两分钟…");
    try {
      const r = await api.adminImportFakaBackup({ fileBase64: file.data, dryRun: false });
      if (!r.ok) { setMsg(`没有搬成：${why(r.reason)}`); return; }
      setPlan(r.plan); setDone(true);
      setMsg("搬好了。看一下上面几条提醒，收款方式打开以后就能开张。");
    } catch {
      setMsg("网络不太好，请稍后再试");
    } finally {
      setBusy(false);
    }
  };
  const counts = plan ? Object.entries(plan.counts).filter(([, v]) => v > 0) : [];
  return (
    <Panel aria-label="从异次元、独角数卡搬来">
      <PanelHead title="从异次元、独角数卡搬来" />
      <p className="adm-pay-about">传原来那家店的数据库备份，不用填网址。异次元：在宝塔「数据库」里点「备份」，下载那个 .sql.gz（或 phpMyAdmin 导出的 .sql）。
        独角数卡 Next：先停掉它，把 db 文件夹里的 dujiao.db 传上来（用 PostgreSQL 的传 pg_dump 导出的 .sql）。
        会搬分类、商品、规格和价格、还没卖出去的卡密。只能搬进一家新装好、还没有商品和订单的店；先看一遍，确认了再点「开始搬」，要再输一次验证器的码。</p>
      <div className="adm-pay-actions">
        <label className="adm-btn-ghost jelly-press" style={{ cursor: busy ? "default" : "pointer" }}>
          {file ? `换一个文件（现在是 ${file.name}）` : "选择数据库备份"}
          <input type="file" accept=".sql,.gz,.zip,.db,.sqlite,.sqlite3" disabled={busy} style={{ display: "none" }} onChange={(e) => void pick(e.target.files?.[0])} />
        </label>
      </div>
      {plan ? (
        <div className="adm-prod-muted" aria-live="polite">
          <p>这是<b>{plan.from}</b>的备份：{counts.length ? counts.map(([k, v]) => `${k} ${v}`).join("，") : "里面没有商品"}。</p>
          {plan.warnings.length ? <ul style={{ margin: "8px 0 0 18px", listStyle: "disc" }}>{plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
        </div>
      ) : null}
      {plan && !done && !msg.startsWith("搬不了") ? <div className="adm-pay-actions"><Button kind="primary" disabled={busy || !counts.length} onClick={() => void go()}>{busy ? "正在搬…" : "开始搬"}</Button></div> : null}
      {msg ? <p aria-live="polite" className="adm-prod-msg" data-ok={msg.startsWith("搬不了") || msg.startsWith("没有") || msg.startsWith("网络") || msg.startsWith("文件") ? "false" : "true"}>{msg}</p> : null}
    </Panel>
  );
}
