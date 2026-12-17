// 店铺资料最上面的「网址」。
// 两种二选一：平台送的网址（前缀.qqai.app，输入前缀马上告诉能不能用，确认后一两分钟换好）；自己的域名（店主加一条 CNAME，
// 平台每两分钟自动去查，生效后自动切过去）。旧网址自动跳到新网址；30 天能换一次。店里只问总控台（server/src/modules/site_address.ts）。
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { orderTime } from "./orderWords";
import { Badge, Button, ConfirmDialog, Panel, PanelHead } from "./ui";

const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");
type Mode = "platform" | "own";

export function SiteAddressCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-site-address"], queryFn: () => api.adminSiteAddress({}), refetchInterval: (query) => (query.state.data?.pending || query.state.data?.own?.domain ? 15_000 : false) });
  const d = q.data;
  const [mode, setMode] = useState<Mode | null>(null);
  const [prefix, setPrefix] = useState("");
  const [host, setHost] = useState("");
  const [checked, setChecked] = useState<{ ok: boolean; reason: string; domain: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Mode | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const want = prefix.trim().toLowerCase();
  const ownHost = host.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  // check the prefix as the owner types (a short pause first)
  useEffect(() => {
    setChecked(null);
    if (!want || !d?.ok || !d.suffix) return;
    const t = window.setTimeout(async () => {
      const r = await api.adminSiteAddress({ prefix: want });
      if (r.ok && r.check) setChecked(r.check);
    }, 500);
    return () => window.clearTimeout(t);
  }, [want, d?.ok, d?.suffix]);

  if (!d) return null;
  if (!d.ok) return d.reason.startsWith("not_hosted") ? null : <Panel><PanelHead title="网址" /><p className="adm-pay-about">{plain(d.reason)}</p></Panel>;
  const own = d.own ?? { domain: "", state: "", note: "", cname: "" };
  const shown: Mode = mode ?? (own.domain || (!d.ours && !d.legacy) ? "own" : "platform");
  const canChangeAt = d.nextChangeAt && d.nextChangeAt > Date.now() ? d.nextChangeAt : 0;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin-site-address"] });
  const run = async (fn: () => Promise<{ ok: boolean; reason: string; domain: string }>, okText: (domain: string) => string) => {
    setBusy(true); setMsg(null);
    try {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: okText(r.domain) } : { ok: false, text: plain(r.reason) });
      if (r.ok) { setPrefix(""); setHost(""); }
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const busyNow = !!d.pending;
  return (
    <Panel aria-label="网址">
      <div className="adm-pay-top">
        <div className="adm-pay-title"><b>网址</b>{d.pending ? <Badge tone="warn">正在换成 {d.pending}</Badge> : d.ours ? <Badge tone="ok">平台送的网址 · 国内能直接打开</Badge> : d.legacy ? <Badge>平台送的网址（旧）</Badge> : <Badge>自己的域名</Badge>}</div>
        <a className="adm-b" data-kind="text" data-size="sm" href={`https://${d.domain}`} target="_blank" rel="noreferrer">打开看看 ↗</a>
      </div>
      <p className="adm-pay-about adm-fig">https://{d.domain}</p>
      {d.error ? <p role="alert" className="adm-prod-msg">上次没换成：{d.error}</p> : null}
      {busyNow ? <p className="adm-pay-about">平台正在把店切到新网址（签证书、接到 Cloudflare），好了会发邮件告诉你；旧网址还能用。</p>
        : canChangeAt && !own.domain ? <p className="adm-pay-about">30 天能换一次，{orderTime(canChangeAt)} 以后可以再换。</p>
        : (
          <>
            <div className="adm-prod-tabs" role="tablist" aria-label="用哪种网址">
              <button type="button" role="tab" aria-selected={shown === "platform"} data-on={shown === "platform" ? "true" : "false"} onClick={() => setMode("platform")}>平台送的网址</button>
              <button type="button" role="tab" aria-selected={shown === "own"} data-on={shown === "own" ? "true" : "false"} onClick={() => setMode("own")}>用自己的域名</button>
            </div>
            {shown === "platform" ? (
              own.domain ? <p className="adm-pay-about">正在配你自己的域名 {own.domain}；要换平台网址，先在「用自己的域名」里点「不用这个了」。</p> : (
                <>
                  {d.legacy ? <p className="adm-pay-about">可以换成更好记的「前缀.{d.suffix}」，旧网址会自动跳过去。</p> : null}
                  <div className="adm-site-prefix">
                    <input className="adm-input" aria-label="新的网址前缀" value={prefix} maxLength={d.max} onChange={(e) => setPrefix(e.target.value.replace(/[^A-Za-z0-9-]/g, ""))} placeholder={d.prefix || "例：maodie"} />
                    <span className="adm-fig">.{d.suffix}</span>
                    <Button kind="outline" disabled={busy || !checked?.ok} onClick={() => setAsk("platform")}>换成这个</Button>
                  </div>
                  <p className="adm-field-hint" aria-live="polite">{!want ? `${d.min}-${d.max} 个小写字母、数字或 -。平台全自动配好，国内能直接打开；换了以后旧网址还能打开，会自动跳到新网址；30 天能换一次。` : !checked ? "正在看能不能用…" : checked.ok ? `可以用：https://${checked.domain}` : plain(checked.reason)}</p>
                </>
              )
            ) : own.domain ? (
              <div className="adm-site-own">
                <p className="adm-pay-about">正在配 <b className="adm-fig">{own.domain}</b>。在你买域名的地方（域名商的 DNS 设置）加一条记录：</p>
                <dl className="adm-site-cname">
                  <dt>类型</dt><dd className="adm-fig">CNAME</dd>
                  <dt>名称 / 主机记录</dt><dd className="adm-fig">{own.domain}<small>（有的域名商只填前面的 {own.domain.split(".")[0]}）</small></dd>
                  <dt>指向 / 记录值</dt><dd className="adm-fig">{own.cname}</dd>
                </dl>
                <p className="adm-field-hint" aria-live="polite">{own.state === "issuing" ? "记录已经生效，Cloudflare 正在签证书，一般几分钟。" : "加好以后不用管，平台每两分钟自动查一次，生效后自动切过去、发邮件告诉你（一般十几分钟，慢的几个小时）。"}{own.note && own.state !== "issuing" && !own.note.startsWith("等你加记录") ? ` ${own.note}` : ""}</p>
                <div className="adm-pay-actions">
                  <Button kind="outline" size="sm" disabled={busy} onClick={() => void run(() => api.adminSiteAddressOwn({ check: true }), () => "查过了。")}>现在查一下</Button>
                  <Button kind="text" size="sm" disabled={busy} onClick={() => void run(() => api.adminSiteAddressOwn({ cancel: true }), (dm) => `不用 ${dm} 了。`)}>不用这个了</Button>
                </div>
              </div>
            ) : (
              <>
                <div className="adm-site-prefix">
                  <input className="adm-input adm-site-host" aria-label="自己的域名" value={host} onChange={(e) => setHost(e.target.value.replace(/\s/g, ""))} placeholder="例：shop.你的域名.com" />
                  <Button kind="outline" disabled={busy || ownHost.split(".").length < 3} onClick={() => setAsk("own")}>用这个域名</Button>
                </div>
                <p className="adm-field-hint">填带前缀的域名，比如 www.你的域名.com 或 shop.你的域名.com（光秃秃的 你的域名.com 用不了）。下一步只要在你买域名的地方加一条记录，剩下平台自动做：签证书、走 Cloudflare（国内能直接打开）。</p>
              </>
            )}
          </>
        )}
      {msg ? <p role="status" className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
      <ConfirmDialog open={ask === "platform"} title={`网址换成 ${checked?.domain ?? ""}`} consequence={`旧网址 https://${d.domain} 还能打开，会自动跳到新网址；以后发给顾客的邮件里都是新网址。\n换好要一两分钟，30 天以后才能再换。`} reversible confirmLabel="换" busy={busy}
        onCancel={() => setAsk(null)} onConfirm={() => { setAsk(null); void run(() => api.adminSiteAddressChange({ prefix: want, secondConfirm: true }), (dm) => `正在换成 ${dm}，一两分钟后就能用，好了会发邮件告诉你。`); }} />
      <ConfirmDialog open={ask === "own"} title={`用自己的域名 ${ownHost}`} consequence={`下一步要你在买域名的地方加一条 CNAME 记录（下面会写清楚）。记录生效后平台自动把店切过去，旧网址 https://${d.domain} 会自动跳到新域名；切过去以后 30 天内不能再换。`} reversible confirmLabel="开始" busy={busy}
        onCancel={() => setAsk(null)} onConfirm={() => { setAsk(null); void run(() => api.adminSiteAddressOwn({ hostname: ownHost, secondConfirm: true }), (dm) => `好，按下面的说明给 ${dm} 加一条记录。`); }} />
    </Panel>
  );
}
