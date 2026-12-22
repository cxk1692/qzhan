// 让货名单收录（只有装在自己服务器上的店有，modules/hmd_listing.ts）：「店铺资料」里的开关和进度；以前装好的店升级以后，首页问店主一次。
// 打开就全自动：不填表、不改商品。写清楚发出去的是什么，关掉会怎样。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { isSelfHosted } from "../brand";
import { Badge, Button, Field, MoreSettings, Panel, PanelHead, Toggle } from "./ui";

const HMD_URL = "https://hmd.ngo";
const plain = (r: string) => r.replace(/^[a-z_]+:\s*/, "");
const ago = (t: number) => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  return m < 2 ? "刚刚" : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.floor(m / 60)} 小时前` : `${Math.floor(m / 1440)} 天前`;
};
const Hmd = () => <a href={HMD_URL} target="_blank" rel="noreferrer">货名单 ↗</a>;

function useHmdListing() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-hmd-listing"], queryFn: () => api.adminHmdListing({}), enabled: isSelfHosted(), staleTime: 30_000 });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = async (on: boolean) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.adminHmdListingSet({ on });
      setMsg(r.ok ? { ok: true, text: on ? "已打开，后面的自动办，你不用做什么" : "已关掉" } : { ok: false, text: plain(r.reason) });
      if (r.ok) await qc.invalidateQueries({ queryKey: ["admin-hmd-listing"] });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return { d: q.data?.ok && q.data.available ? q.data : null, busy, msg, set };
}

/** 在货名单的站长后台认领这家店：那边给的验证码粘贴到这里，写进价目表文件，店名和商品都不用动 */
function ClaimCode({ code }: { code: string }) {
  const qc = useQueryClient();
  const [v, setV] = useState(code);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.adminHmdListingCode({ code: v });
      setMsg(r.ok ? { ok: true, text: v.trim() ? "已保存，货名单下次来读你的店就认得了" : "已去掉" } : { ok: false, text: plain(r.reason) });
      if (r.ok) await qc.invalidateQueries({ queryKey: ["admin-hmd-listing"] });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <MoreSettings title="认领这家店（可以不弄）" defaultOpen={!!code}>
      <p className="adm-prod-muted">在<a href={`${HMD_URL}/apply/owner`} target="_blank" rel="noreferrer">货名单的站长后台 ↗</a>认领以后，能看到每天有多少人从那里点进你的店。它会给你一个 hmd- 开头的验证码，粘贴到下面，点保存。</p>
      <Field label="货名单验证码" hint="验证过了就可以清空。">
        {(id) => <input id={id} className="adm-input" value={v} placeholder="hmd-xxxxxxxx" autoComplete="off" spellCheck={false} maxLength={40} onChange={(e) => setV(e.target.value)} />}
      </Field>
      <Button disabled={busy || v.trim().toLowerCase() === code} onClick={() => void save()}>保存</Button>
      {msg ? <p role="status" aria-live="polite" className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
    </MoreSettings>
  );
}

/** 店铺资料：开关 + 现在到哪一步了 */
export function HmdListingCard() {
  const { d, busy, msg, set } = useHmdListing();
  if (!d) return null;
  const on = d.choice === "1";
  return (
    <Panel aria-label="让比价网站收录">
      <PanelHead title="让比价网站收录你的店" aside={<Badge tone={d.tone === "ok" ? "ok" : d.tone === "bad" ? "bad" : d.tone === "wait" ? "gold" : "plain"}>{d.title}</Badge>} />
      <p className="adm-pay-about"><Hmd /> 是本项目作者做的免费比价网站：顾客在那里比各家的价格，点一下就到你店里买。打开以后，店里有能买的商品时自动提交，改价、上架、卖完都自动跟着变。</p>
      <label className="adm-contacts-show mt-2">
        <Toggle checked={on} disabled={busy} onChange={(v) => void set(v)} label="让货名单收录" />
        <span>{on ? "开着" : "关着"}</span>
      </label>
      {on ? <p className="adm-prod-muted mt-2">{d.text}{d.lastReadAt ? ` 货名单上次来读：${ago(d.lastReadAt)}。` : ""}</p> : null}
      <p className="adm-prod-muted mt-2">公开的只有顾客在店里本来就看得到的：店名、商品名、价格、有没有货{d.fileUrl ? <>（<a href={d.fileUrl} target="_blank" rel="noreferrer">看看这个文件 ↗</a>）</> : null}。库存数、订单、顾客、你的资料都不会给。关掉以后，货名单下次来读就把你的店下架。</p>
      {msg ? <p role="status" aria-live="polite" className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
      {on ? <ClaimCode code={d.code} /> : null}
    </Panel>
  );
}

/** 首页：以前装好的店升级到这一版，问店主一次；选了哪个都不再出现 */
export function HmdListingAsk() {
  const { d, busy, msg, set } = useHmdListing();
  if (!d || d.choice !== "") return null;
  return (
    <Panel aria-label="让比价网站收录">
      <PanelHead title="要不要让比价网站帮你带客人？" />
      <p className="adm-pay-about"><Hmd /> 是本项目作者做的免费比价网站，顾客在那里比价，点一下就到你店里买。点「让它收录」就行，不用填表；公开的只有店名、商品名、价格和有没有货，随时能在「店铺资料」关掉。</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button kind="primary" disabled={busy} onClick={() => void set(true)}>让它收录</Button>
        <Button kind="text" disabled={busy} onClick={() => void set(false)}>不用了</Button>
      </div>
      {msg && !msg.ok ? <p role="alert" className="adm-prod-msg" data-ok="false">{msg.text}</p> : null}
    </Panel>
  );
}
