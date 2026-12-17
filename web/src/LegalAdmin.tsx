// 后台「店铺 › 法律文书」（公司信息 2026-11-02 起在「店铺资料」，admin/ProfilePage.tsx）。原「店铺设置 › 法律与公司信息」（2026-10-23，法律文书第二步，清单第 6 项）。只有站长能打开。
// 公司信息卡（页脚、邮件、AI 回答都读这几个设置）、五份文书的现行 / 待生效版本、中英两栏 Markdown 编辑器 + 预览、
// 发布新版本（要再输一次验证码，api.ts 自动弹框）、同意记录查询。旧版本永远不改，发布 = 新增一个版本。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { MarkdownLite } from "./Legal";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

const card = "rounded-xl border border-white/10 bg-white/[0.03] p-4";
const input = "w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-white/30";
const btn = "rounded-lg border border-white/15 px-3 py-1.5 text-sm text-white/85 hover:bg-white/10 disabled:opacity-50";
const goldBtn = "rounded-lg bg-[#c9a227] px-3 py-1.5 text-sm font-medium text-black disabled:opacity-50";

const STATE_LABEL: Record<string, string> = { current: "现行", pending: "待生效", old: "旧版" };

function fmt(ts: number): string { return ts ? new Date(ts).toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—"; }
function reasonText(reason: string): string {
  const i = reason.indexOf(":");
  return i > 0 ? reason.slice(i + 1).trim() : reason;
}

type Draft = { doc: string; title: string; bodyZh: string; bodyEn: string; changeNote: string; effectiveDate: string; isMajor: boolean; fromVersion: number };

export function LegalAdmin() {
  const qc = useQueryClient();
  const [msg, setMsg] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<"zh" | "en" | null>(null);
  const [viewing, setViewing] = useState<{ doc: string; title: string; version: number; bodyZh: string; bodyEn: string; lang: "zh" | "en" } | null>(null);
  const [lookup, setLookup] = useState({ orderId: "", partner: "" });

  const ov = useQuery({ queryKey: ["adminLegalOverview"], queryFn: () => api.adminLegalOverview({}) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["adminLegalOverview"] });

  const loadVersion = async (doc: string, version: number) => {
    const r = await api.adminLegalVersion({ doc: doc as "terms", version });
    if (!r.ok) { setMsg(`读取失败：${reasonText(r.reason)}`); return null; }
    return r;
  };
  const startEdit = async (doc: string, title: string, version: number, today: string) => {
    const r = await loadVersion(doc, version);
    if (!r) return;
    setViewing(null); setPreview(null);
    setDraft({ doc, title, bodyZh: r.bodyZh, bodyEn: r.bodyEn, changeNote: "", effectiveDate: today, isMajor: false, fromVersion: version });
  };
  const publish = useMutation({
    mutationFn: (d: Draft) => api.adminPublishLegalDocument({ doc: d.doc as "terms", bodyZh: d.bodyZh, bodyEn: d.bodyEn, changeNote: d.changeNote, effectiveDate: d.effectiveDate, isMajor: d.isMajor }),
    onSuccess: (r, d) => {
      if (r.ok) { setMsg(`已发布《${d.title}》v${r.version}，${d.effectiveDate} 起生效`); setDraft(null); refresh(); }
      else setMsg(r.reason.startsWith("step_up_required") ? "没有发布：要先输验证码确认是你本人" : `没有发布：${reasonText(r.reason)}`);
    },
  });
  const setGate = useMutation({ mutationFn: (on: boolean) => api.adminUpdateSetting({ key: "legal_partner_accept_required", value: on ? "1" : "0" }), onSuccess: (r) => { setMsg(r.ok ? "已保存" : `没有成功：${reasonText(r.reason)}`); refresh(); } });
  const consents = useMutation({ mutationFn: () => api.adminLegalConsents({ orderId: lookup.orderId.trim() || undefined, partner: lookup.orderId.trim() ? undefined : lookup.partner.trim() || undefined }) });

  if (ov.isLoading) return <div className="p-6 text-white/60">加载中…</div>;
  const d = ov.data;
  if (!d?.ok) return <div className="p-6 text-red-300">{d?.reason?.startsWith("owner_only") ? "这个页面只有站长（所有者）能打开。" : `读取失败：${d ? reasonText(d.reason) : String(ov.error ?? "")}`}</div>;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">法律文书</h2>
        <p className="mt-1 text-sm text-white/60">服务条款、隐私政策、退款与交付政策、合作分站协议、推广员协议。改文书就是发布一个新版本，旧版本一直留着；可以定在以后某天生效，到那天北京时间 0 点自动换成新版。顾客下单、合作伙伴同意时记下的是当时的版本。</p>
      </div>
      {msg ? <div role="status" className="rounded-lg border border-[#c9a227]/40 bg-[#c9a227]/10 px-3 py-2 text-sm text-white">{msg}</div> : null}

      <p className="text-sm text-white/60">店名、客服邮箱和公司信息在「店铺 › 店铺资料」里改（公司信息在那一页的「更多设置」里），文书里用的就是那里填的。</p>

      <section className={card}>
        <h3 className="font-semibold text-white">文书</h3>
        <div className="mt-3 space-y-3">
          {d.docs.map((doc) => (
            <div key={doc.doc} className="rounded-lg border border-white/10 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-medium text-white">{doc.title} <a href={`/legal/${doc.doc}`} target="_blank" rel="noreferrer" className="ml-1 text-xs text-[#f2cf57] underline">看前台页面</a></p>
                  <p className="text-xs text-white/60">{doc.current ? `现行 v${doc.current.version} · ${doc.current.effectiveDate} 生效 · 发布于 ${fmt(doc.current.publishedAt)}` : "还没有版本"}</p>
                  {doc.pending.map((p) => <p key={p.version} className="text-xs text-amber-200">待生效 v{p.version} · {p.effectiveDate} 生效{p.isMajor ? " · 重大变更" : ""}{p.changeNote ? ` · ${p.changeNote}` : ""}</p>)}
                </div>
                {doc.current ? <button type="button" className={btn} onClick={() => void startEdit(doc.doc, doc.title, (doc.pending[doc.pending.length - 1] ?? doc.current)!.version, d.today)}>写新版本</button> : null}
              </div>
              <details className="mt-2 text-xs text-white/70">
                <summary className="cursor-pointer text-white/50">全部版本（{doc.versions.length}）</summary>
                <ul className="mt-1 space-y-1">
                  {doc.versions.map((v) => (
                    <li key={v.version} className="flex flex-wrap items-center gap-2">
                      <span className="text-white">v{v.version}</span>
                      <span className="rounded-full bg-white/10 px-2">{STATE_LABEL[v.state] ?? v.state}</span>
                      <span>{v.effectiveDate} 生效 · 发布 {fmt(v.publishedAt)}{v.isMajor ? " · 重大变更" : ""}</span>
                      <span className="text-white/50">{v.changeNote}</span>
                      <button type="button" className="underline" onClick={() => void loadVersion(doc.doc, v.version).then((r) => r && setViewing({ doc: doc.doc, title: doc.title, version: v.version, bodyZh: r.bodyZh, bodyEn: r.bodyEn, lang: "zh" }))}>查看</button>
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          ))}
        </div>
        <label className="mt-4 flex items-start gap-2 text-sm text-white/80">
          <input type="checkbox" className="mt-1" checked={d.partnerGate} disabled={setGate.isPending} onChange={(e) => setGate.mutate(e.target.checked)} />
          <span>合作伙伴没同意最新的《合作分站协议》之前，后台只能查看（改价、店铺资料、二级合作伙伴、结算确认都暂停）。关掉就只弹提示、不限制。</span>
        </label>
      </section>

      {viewing ? (
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-white">《{viewing.title}》v{viewing.version}</h3>
            <div className="flex gap-2">
              <button type="button" className={btn} onClick={() => setViewing({ ...viewing, lang: viewing.lang === "zh" ? "en" : "zh" })}>{viewing.lang === "zh" ? "看英文" : "看中文"}</button>
              <button type="button" className={btn} onClick={() => setViewing(null)}>关闭</button>
            </div>
          </div>
          <div className="mt-3 max-h-[60vh] overflow-y-auto rounded-lg bg-black/30 p-3 text-sm leading-relaxed text-white/90"><MarkdownLite text={viewing.lang === "zh" ? viewing.bodyZh : viewing.bodyEn} /></div>
        </section>
      ) : null}

      {draft ? (
        <section className={card}>
          <h3 className="font-semibold text-white">《{draft.title}》新版本（从 v{draft.fromVersion} 改起）</h3>
          <p className="mt-1 text-xs text-white/50">只能用文字、标题（###）、列表（- 或 1.）、表格（| a | b |）、加粗（**字**）和链接（[文字](/legal/terms) 或 https:// 或 mailto:）。不能放图片、HTML 或代码。</p>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            {(["zh", "en"] as const).map((l) => (
              <div key={l}>
                <div className="flex items-center justify-between text-sm text-white/80"><span>{l === "zh" ? "中文" : "English"}</span><button type="button" className="text-xs underline" onClick={() => setPreview(preview === l ? null : l)}>{preview === l ? "回到编辑" : "预览"}</button></div>
                {preview === l
                  ? <div className="mt-1 h-[50vh] overflow-y-auto rounded-lg border border-white/15 bg-black/30 p-3 text-sm leading-relaxed text-white/90"><MarkdownLite text={l === "zh" ? draft.bodyZh : draft.bodyEn} /></div>
                  : <textarea className={`${input} mt-1 h-[50vh] font-mono text-xs leading-relaxed`} value={l === "zh" ? draft.bodyZh : draft.bodyEn} onChange={(e) => setDraft({ ...draft, [l === "zh" ? "bodyZh" : "bodyEn"]: e.target.value })} aria-label={l === "zh" ? "中文正文" : "英文正文"} />}
              </div>
            ))}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block text-sm text-white/80"><span>变更说明（必填，合作伙伴重新同意时会看到）</span><input className={`${input} mt-1`} value={draft.changeNote} maxLength={500} onChange={(e) => setDraft({ ...draft, changeNote: e.target.value })} /></label>
            <label className="block text-sm text-white/80"><span>生效日期（北京时间当天 0 点起）</span><input type="date" className={`${input} mt-1`} value={draft.effectiveDate} min={d.today} onChange={(e) => setDraft({ ...draft, effectiveDate: e.target.value })} /></label>
          </div>
          <label className="mt-3 flex items-start gap-2 text-sm text-white/80">
            <input type="checkbox" className="mt-1" checked={draft.isMajor} onChange={(e) => setDraft({ ...draft, isMajor: e.target.checked })} />
            <span>重大变更（通知合作伙伴重新同意）{draft.doc === "agent" ? "：生效后合作伙伴、批发商下次登录要重新勾选同意。" : "：会记在版本里；目前只有《合作分站协议》会要求合作伙伴重新同意。"}</span>
          </label>
          {draft.doc === "refund" ? <p className="mt-2 text-xs text-amber-200">改了交付时间或退款时限的话，记得同步「AI 客服 › 问答库」里的「退款规则」「交付时间」两条。</p> : null}
          <div className="mt-4 flex gap-2">
            <button type="button" className={goldBtn} disabled={publish.isPending} onClick={async () => { if (await confirmBox(`发布《${draft.title}》新版本，${draft.effectiveDate} 起生效？发布后不能修改，只能再发一个新版本。`)) publish.mutate(draft); }}>{publish.isPending ? "正在发布…" : "发布（要输验证码）"}</button>
            <button type="button" className={btn} onClick={() => { setDraft(null); setPreview(null); }}>不发了</button>
          </div>
        </section>
      ) : null}

      <section className={card}>
        <h3 className="font-semibold text-white">同意记录查询</h3>
        <p className="mt-1 text-xs text-white/50">按订单号查顾客下单时同意的版本（购物车订单一起显示整车的记录）；或按合作伙伴查：partner:12、wholesaler:3、合作伙伴邮箱、合作伙伴码、批发商联系方式、合作申请单号。</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <input className={input} placeholder="订单号" value={lookup.orderId} onChange={(e) => setLookup({ ...lookup, orderId: e.target.value })} aria-label="订单号" />
          <input className={input} placeholder="合作伙伴" value={lookup.partner} onChange={(e) => setLookup({ ...lookup, partner: e.target.value })} aria-label="合作伙伴" />
          <button type="button" className={btn} disabled={consents.isPending || (!lookup.orderId.trim() && !lookup.partner.trim())} onClick={() => consents.mutate()}>查询</button>
        </div>
        {consents.data ? (
          consents.data.ok ? (
            <div className="mt-3 overflow-x-auto text-sm text-white/80">
              <p className="text-xs text-white/50">{consents.data.subject}</p>
              {consents.data.orderLegacy ? <p className="mt-1 text-xs text-white/50">订单上的旧记录：{consents.data.orderLegacy.agreedAt ? `${fmt(consents.data.orderLegacy.agreedAt)} 同意，页面报的版本 ${consents.data.orderLegacy.versions || "—"}，IP ${consents.data.orderLegacy.ip || "—"}` : "没有勾选记录"}</p> : null}
              {consents.data.consents.length === 0 ? <p className="mt-2 text-white/60">没有同意记录。</p> : (
                <table className="mt-2 w-full min-w-[560px] text-left text-xs">
                  <thead><tr className="text-white/50"><th className="py-1 pr-2">文书</th><th className="pr-2">版本</th><th className="pr-2">时间</th><th className="pr-2">对象</th><th className="pr-2">IP</th><th>站点</th></tr></thead>
                  <tbody>{consents.data.consents.map((c, i) => <tr key={i} className="border-t border-white/10"><td className="py-1 pr-2">{c.title}</td><td className="pr-2">v{c.version}</td><td className="pr-2">{fmt(c.agreedAt)}</td><td className="pr-2">{c.subjectType}:{c.subjectId}</td><td className="pr-2">{c.ip || "—"}</td><td>{c.siteId || "—"}</td></tr>)}</tbody>
                </table>
              )}
            </div>
          ) : <p className="mt-3 text-sm text-red-300">{reasonText(consents.data.reason)}</p>
        ) : null}
      </section>
    </div>
  );
}
