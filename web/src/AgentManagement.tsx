import { useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, settlementRefineAdminApi } from "./api";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";
const PAGE_SIZE = 20;

type AgentListResult = Awaited<ReturnType<typeof api.adminListAgents>>;
type Agent = AgentListResult["agents"][number];
type Application = AgentListResult["applications"][number];
type MainSection = "archives" | "finance" | "applications" | "history" | "recruiting";
type DetailTab = "overview" | "commission" | "brand" | "children" | "settlements";
type ApplicationDraft = {
  goodsRatePct: number;
  openCardRatePct: number;
  rechargeRatePct: number;
  gptTopupRatePct: number;
  attributionDays: number;
  mode: "custom" | "random";
  customCode: string;
  reason: string;
};
type ConfirmState = { title: string; detail: string; actionLabel: string; tone?: "danger"; run: () => Promise<void> };

function money(value: string | number): string {
  const amount = Number(value || 0);
  return `¥${Number.isFinite(amount) ? amount.toFixed(2) : "0.00"}`;
}

function statusLabel(value: string): string {
  if (value === "approved") return "已通过";
  if (value === "pending") return "待审核";
  if (value === "rejected") return "已拒绝";
  if (value === "disabled") return "已冻结";
  if (value === "archived") return "已归档";
  if (value === "closed" || value === "paid" || value === "已结算") return "已结算";
  if (value === "pending_review") return "待审核";
  if (value === "open") return "草稿";
  return value || "—";
}

// 合作伙伴状态只认 approved / pending / rejected / disabled。别的值（比如直接写进库的 'frozen'）一律当「已冻结」，
// 显示「解冻合作伙伴」按钮（解冻 = 设为 approved）。
function agentStatusOf(value: string): "approved" | "pending" | "rejected" | "disabled" {
  return value === "approved" || value === "pending" || value === "rejected" ? value : "disabled";
}

// 2026-10-27 合作伙伴归档：归档的合作伙伴默认不在列表和搜索里，状态选「已归档」才看得到；归档期间不能登录、链接不认（和冻结一样）。
function agentListStatus(agent: Pick<Agent, "status" | "archivedAt">): "approved" | "pending" | "rejected" | "disabled" | "archived" {
  return agent.archivedAt != null ? "archived" : agentStatusOf(agent.status);
}

function tierLabel(value: Agent["tier"]): string {
  return value === "gold" ? "黄金" : value === "platinum" ? "紫金" : "黑金";
}

function currentMonth(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function Pagination({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages <= 1) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
      <p className="text-[11.5px] text-white/45">共 {total} 条，第 {page} / {pages} 页</p>
      <div className="flex gap-2">
        <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white disabled:opacity-35">上一页</button>
        <button type="button" disabled={page >= pages} onClick={() => onChange(page + 1)} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white disabled:opacity-35">下一页</button>
      </div>
    </div>
  );
}

// 2026-10-25 (0191): 申请表上「是否接受合作门槛金额」的回答；加这个问题之前的申请没有填
function ThresholdBadge({ answer }: { answer: string | null }) {
  const label = answer === "accept" ? "门槛：接受" : answer === "decline" ? "门槛：暂不接受" : "门槛：旧申请未填";
  const tone = answer === "accept" ? "bg-emerald-400/15 text-emerald-200" : answer === "decline" ? "bg-red-400/15 text-red-200" : "bg-white/10 text-white/55";
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[10.5px] font-black ${tone}`} title="申请表问题：成为合作伙伴有门槛金额（不是免费的），具体金额审核时会告诉你。你是否接受？">{label}</span>;
}

function StatusBadge({ status }: { status: string }) {
  const good = status === "approved" || status === "closed" || status === "paid" || status === "已结算";
  const bad = status === "rejected" || status === "disabled";
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[10.5px] font-black ${good ? "bg-emerald-400/15 text-emerald-200" : bad ? "bg-red-400/15 text-red-200" : status === "archived" ? "bg-white/10 text-white/60" : "bg-amber-300/15 text-amber-100"}`}>{statusLabel(status)}</span>;
}

// ---- 结算单细化（确认状态 / 批量标记已结算）----
// 后端 agentSettlements 查询接口可能不返回 confirmedAt / payoutMethod 等
// 新字段，这里全部按可选字段兼容：有 confirmedAt 或 status=confirmed 视为
// 已确认，status=paid（或已有关联打款记录）视为已结算。
type AgentSettlementItem = Agent["settlements"][number] & {
  weekKey?: string | null;
  ordersCount?: number | null;
  confirmedAt?: number | null;
  paidAt?: number | null;
  payoutMethod?: string | null;
  payoutAccount?: string | null;
  autoConfirmed?: number | boolean | null;
};

type SettlementPhase = "pending" | "confirmed" | "paid";

function settlementPhaseOf(item: AgentSettlementItem): SettlementPhase {
  const status = item.status ?? "";
  if (status === "paid" || status === "closed" || status === "已结算" || item.paidAt != null) return "paid";
  if (status === "confirmed" || item.confirmedAt != null) return "confirmed";
  return "pending";
}

function SettlementPhaseBadge({ phase }: { phase: SettlementPhase }) {
  const label = phase === "paid" ? "已结算" : phase === "confirmed" ? "已确认" : "待确认";
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[10.5px] font-black ${phase === "paid" ? "bg-emerald-400/15 text-emerald-200" : phase === "confirmed" ? "bg-sky-400/15 text-sky-200" : "bg-amber-300/15 text-amber-100"}`}>{label}</span>;
}

function formatSettlementTime(value: number | null | undefined): string {
  if (value == null) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="text-[11px] font-bold text-white/55">{label}</span>{children}</label>;
}

const inputClass = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white placeholder:text-white/30";
const primaryClass = "rounded-full px-4 py-2.5 text-[12.5px] font-black text-black disabled:opacity-40";
const secondaryClass = "rounded-full border border-white/20 px-4 py-2.5 text-[12px] font-bold text-white/80 disabled:opacity-40";

export function AgentManagement() {
  const qc = useQueryClient();
  const agentsQ = useQuery({ queryKey: ["admin-agents"], queryFn: () => api.adminListAgents({}) });
  const v2Q = useQuery({ queryKey: ["admin-agent-v2"], queryFn: () => api.adminAgentV2Overview({}) });
  const settingsQ = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}) });
  const [section, setSection] = useState<MainSection>("archives");
  const [selectedAgentId, setSelectedAgentId] = useState<number | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("overview");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [oneTimeKey, setOneTimeKey] = useState<{ label: string; key: string } | null>(null);

  const agents = agentsQ.data?.agents ?? [];
  const applications = agentsQ.data?.applications ?? [];
  const selectedAgent = agents.find((agent) => agent.id === selectedAgentId) ?? null;
  const selectedMeta = v2Q.data?.agents.find((agent) => agent.id === selectedAgentId);

  const [agentSearch, setAgentSearch] = useState("");
  const [agentType, setAgentType] = useState<"all" | "1" | "2">("all");
  const [agentStatus, setAgentStatus] = useState("all");
  const [agentPage, setAgentPage] = useState(1);
  const filteredAgents = useMemo(() => {
    const term = agentSearch.trim().toLocaleLowerCase();
    return agents.filter((agent) => {
      const meta = v2Q.data?.agents.find((row) => row.id === agent.id);
      if (agentType !== "all" && meta?.level !== Number(agentType)) return false;
      // 归档的合作伙伴只在「已归档」里出现，「全部状态」和搜索都不带它们
      const listStatus = agentListStatus(agent);
      if (agentStatus === "archived" ? listStatus !== "archived" : listStatus === "archived" || (agentStatus !== "all" && listStatus !== agentStatus)) return false;
      if (!term) return true;
      return [agent.name, agent.refCode, agent.contact, agent.email, String(agent.agentNumber)].some((value) => value.toLocaleLowerCase().includes(term));
    });
  }, [agentSearch, agentStatus, agentType, agents, v2Q.data?.agents]);
  const archivedCount = agents.filter((agent) => agent.archivedAt != null).length;
  const pagedAgents = filteredAgents.slice((agentPage - 1) * PAGE_SIZE, agentPage * PAGE_SIZE);
  const [checkedAgentIds, setCheckedAgentIds] = useState<number[]>([]);
  useEffect(() => { setAgentPage(1); setCheckedAgentIds([]); }, [agentSearch, agentType, agentStatus]);
  const toggleChecked = (id: number, on: boolean) => setCheckedAgentIds((current) => on ? [...new Set([...current, id])] : current.filter((value) => value !== id));
  const archiveAgents = (ids: number[], label: string) => setConfirm({
    title: "确认归档合作伙伴",
    detail: `${label}\n归档后：合作档案默认不再显示，不能登录，专属链接不再认。\n订单、佣金、结算单、链接记录都保留。以后可以在「已归档」里恢复，恢复后回到归档前的状态。`,
    actionLabel: "确认归档",
    run: async () => {
      const result = await api.adminArchiveAgents({ agentIds: ids });
      if (!result.ok) { setMessage(result.reason); return; }
      const skipped = result.skipped.length ? `，${result.skipped.length} 个没归档（已归档或找不到）` : "";
      setMessage(`已归档 ${result.archived} 个合作伙伴${skipped}`);
      setCheckedAgentIds([]);
      setSelectedAgentId(null);
      await refreshAgents();
    },
  });
  const restoreAgent = async (agent: Agent) => {
    setBusy(true);
    try {
      const result = await api.adminRestoreAgent({ agentId: agent.id });
      setMessage(result.ok ? `${agent.name} 已恢复，状态：${statusLabel(agentStatusOf(result.status))}` : result.reason);
      if (result.ok) await refreshAgents();
    } finally { setBusy(false); }
  };
  const deleteAgent = async (agent: Agent) => {
    setBusy(true);
    try {
      const check = await api.adminDeleteAgent({ agentId: agent.id, dryRun: true });
      if (!check.ok) { setMessage(check.reason); return; }
      if (!check.deletable) { setMessage(`不能彻底删除「${agent.name}」：${check.blockers.join("；")}。可以一直归档着，记录都保留。`); return; }
      setConfirm({
        title: "确认彻底删除合作伙伴",
        detail: `${agent.name}（专属码 ${agent.refCode}）\n这个合作伙伴没有订单、佣金、结算单、余额和下级。删除后档案、定价和品牌设置都没了，不能恢复。\n专属码会先停用 30 天。需要再输入一次动态验证码。`,
        actionLabel: "彻底删除",
        tone: "danger",
        run: async () => {
          const result = await api.adminDeleteAgent({ agentId: agent.id });
          setMessage(result.ok ? `${agent.name} 已彻底删除` : result.reason);
          if (result.ok) { setSelectedAgentId(null); await refreshAgents(); }
        },
      });
    } finally { setBusy(false); }
  };

  const [financeMonth, setFinanceMonth] = useState(currentMonth());
  const [financeType, setFinanceType] = useState<"all" | "1" | "2">("all");
  const [financeSearch, setFinanceSearch] = useState("");
  const [financePage, setFinancePage] = useState(1);
  const financeRows = useMemo(() => agents.filter((agent) => {
    const meta = v2Q.data?.agents.find((row) => row.id === agent.id);
    return (financeType === "all" || meta?.level === Number(financeType)) && (!financeSearch.trim() || agent.name.toLocaleLowerCase().includes(financeSearch.trim().toLocaleLowerCase()));
  }).map((agent) => {
    const month = agent.monthly.find((row) => row.month === financeMonth);
    return { agent, sales: Number(month?.sales ?? 0), commission: Number(month?.commission ?? 0) };
  }), [agents, financeMonth, financeSearch, financeType, v2Q.data?.agents]);
  const financeTotals = financeRows.reduce((sum, row) => ({ sales: sum.sales + row.sales, commission: sum.commission + row.commission, pending: sum.pending + Number(row.agent.pendingSettlement || 0) }), { sales: 0, commission: 0, pending: 0 });
  const pagedFinance = financeRows.slice((financePage - 1) * PAGE_SIZE, financePage * PAGE_SIZE);
  useEffect(() => setFinancePage(1), [financeMonth, financeType, financeSearch]);

  const [applicationSearch, setApplicationSearch] = useState("");
  const [applicationStatus, setApplicationStatus] = useState("pending");
  const [applicationPage, setApplicationPage] = useState(1);
  const [applicationDrafts, setApplicationDrafts] = useState<Record<string, ApplicationDraft>>({});
  const filteredApplications = useMemo(() => {
    const term = applicationSearch.trim().toLocaleLowerCase();
    return applications.filter((item) => (applicationStatus === "all" || item.status === applicationStatus) && (!term || [item.applicantName, item.email, item.contact, item.id].some((value) => value.toLocaleLowerCase().includes(term))));
  }, [applicationSearch, applicationStatus, applications]);
  const pagedApplications = filteredApplications.slice((applicationPage - 1) * PAGE_SIZE, applicationPage * PAGE_SIZE);
  useEffect(() => setApplicationPage(1), [applicationSearch, applicationStatus]);

  const [historySearch, setHistorySearch] = useState("");
  const [historyType, setHistoryType] = useState("all");
  const [historyPage, setHistoryPage] = useState(1);
  const historyRows = useMemo(() => {
    const term = historySearch.trim().toLocaleLowerCase();
    return applications.filter((item) => item.status !== "pending" && (historyType === "all" || item.status === historyType) && (!term || [item.applicantName, item.email, item.id].some((value) => value.toLocaleLowerCase().includes(term)))).sort((left, right) => (right.reviewedAt ?? right.createdAt) - (left.reviewedAt ?? left.createdAt));
  }, [applications, historySearch, historyType]);
  const pagedHistory = historyRows.slice((historyPage - 1) * PAGE_SIZE, historyPage * PAGE_SIZE);
  useEffect(() => setHistoryPage(1), [historySearch, historyType]);

  const [profileDraft, setProfileDraft] = useState({ name: "", contact: "", email: "", customDomain: "", notes: "", goodsRatePct: 0, openCardRatePct: 0, rechargeRatePct: 0, gptTopupRatePct: 3, attributionDays: 30 });
  const [brandDraft, setBrandDraft] = useState({ storeName: "", contact: "", color: "#c9a227" });
  const [brandLogo, setBrandLogo] = useState<File | null>(null);
  const [agentNumber, setAgentNumber] = useState("");
  const [customCode, setCustomCode] = useState("");
  const [childShareDrafts, setChildShareDrafts] = useState<Record<number, string>>({});
  useEffect(() => {
    if (!selectedAgent) return;
    setProfileDraft({ name: selectedAgent.name, contact: selectedAgent.contact, email: selectedAgent.email, customDomain: selectedAgent.customDomain, notes: selectedAgent.notes, goodsRatePct: selectedAgent.goodsRatePct, openCardRatePct: selectedAgent.openCardRatePct, rechargeRatePct: selectedAgent.rechargeRatePct, gptTopupRatePct: selectedAgent.gptTopupRatePct, attributionDays: selectedAgent.attributionDays });
    setBrandDraft({ storeName: selectedAgent.brandStoreName, contact: selectedAgent.brandContact, color: selectedAgent.brandColor });
    setBrandLogo(null);
    setAgentNumber(String(selectedAgent.agentNumber));
    setCustomCode("");
  }, [selectedAgent]);

  const [showCreate, setShowCreate] = useState(false);
  const [createDraft, setCreateDraft] = useState({ name: "", contact: "", goodsRatePct: 10, openCardRatePct: 0, rechargeRatePct: 0, gptTopupRatePct: 3 });
  const [recruitDraft, setRecruitDraft] = useState({ blackGold: "0.92", blackGoldGpt: "0.97", enabled: "1", text: "我要合作", subtext: "分享赚钱，轻松创业", link: "#/agent" });
  const [posterFile, setPosterFile] = useState<File | null>(null);
  useEffect(() => {
    const settings = settingsQ.data?.settings;
    if (!settings) return;
    setRecruitDraft({ blackGold: settings.black_gold_price_ratio ?? "0.92", blackGoldGpt: settings.black_gold_price_ratio_gpt ?? "0.97", enabled: settings.promo_card_enabled ?? "1", text: settings.promo_card_text ?? "我要合作", subtext: settings.promo_card_subtext ?? "分享赚钱，轻松创业", link: settings.promo_card_link ?? "#/agent" });
  }, [settingsQ.data?.settings]);

  const refreshAgents = async () => Promise.all([qc.invalidateQueries({ queryKey: ["admin-agents"] }), qc.invalidateQueries({ queryKey: ["admin-agent-v2"] })]);
  const runConfirmed = async () => {
    if (!confirm) return;
    const action = confirm.run;
    setConfirm(null);
    setBusy(true);
    try { await action(); } finally { setBusy(false); }
  };
  const openAgent = (id: number, tab: DetailTab = "overview") => { setSelectedAgentId(id); setDetailTab(tab); setSection("archives"); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const copyText = async (value: string, label: string) => {
    try { await navigator.clipboard.writeText(value); setMessage(`${label}已复制`); } catch { setMessage("复制失败，请长按内容手动复制"); }
  };
  const fileToBase64 = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(file);
  });

  const saveProfile = async () => {
    if (!selectedAgent) return;
    setBusy(true);
    try {
      // status is not sent: it changes only through 冻结 / 解冻 (adminSetAgentStatus), so an odd stored value is never echoed back
      const result = await api.adminUpsertAgent({ id: selectedAgent.id, name: profileDraft.name, contact: profileDraft.contact, email: profileDraft.email.trim(), notes: profileDraft.notes, goodsRatePct: profileDraft.goodsRatePct, openCardRatePct: profileDraft.openCardRatePct, rechargeRatePct: profileDraft.rechargeRatePct, gptTopupRatePct: profileDraft.gptTopupRatePct, attributionDays: profileDraft.attributionDays });
      setMessage(result.ok ? "合作伙伴资料已保存" : result.reason);
      if (result.ok) await refreshAgents();
    } finally { setBusy(false); }
  };

  const saveBrand = async () => {
    if (!selectedAgent) return;
    setBusy(true);
    try {
      const logoBase64 = brandLogo ? await fileToBase64(brandLogo) : undefined;
      const logoMime = brandLogo && (["image/png", "image/jpeg", "image/webp"] as const).includes(brandLogo.type as "image/png" | "image/jpeg" | "image/webp") ? brandLogo.type as "image/png" | "image/jpeg" | "image/webp" : undefined;
      if (brandLogo && !logoMime) { setMessage("Logo 只支持 JPG PNG 或 WebP"); return; }
      const result = await api.adminSaveAgentBranding({ agentId: selectedAgent.id, storeName: brandDraft.storeName, contact: brandDraft.contact, color: brandDraft.color, logoBase64, logoMime });
      setMessage(result.ok ? "品牌设置已保存" : result.reason);
      if (result.ok) { setBrandLogo(null); await refreshAgents(); }
    } catch { setMessage("Logo 读取失败，请重新选择"); } finally { setBusy(false); }
  };

  const applicationDraft = (item: Application): ApplicationDraft => applicationDrafts[item.id] ?? { goodsRatePct: 10, openCardRatePct: 0, rechargeRatePct: 0, gptTopupRatePct: 3, attributionDays: 30, mode: "custom", customCode: "", reason: "" };
  const updateApplicationDraft = (item: Application, patch: Partial<ApplicationDraft>) => setApplicationDrafts((current) => ({ ...current, [item.id]: { ...applicationDraft(item), ...patch } }));
  const approveApplication = async (item: Application) => {
    const draft = applicationDraft(item);
    if (!draft.reason.trim()) { setMessage("通过申请前请填写审核原因"); return; }
    const result = await api.adminApproveAgentApplication({ applicationId: item.id, goodsRatePct: draft.goodsRatePct, openCardRatePct: draft.openCardRatePct, rechargeRatePct: draft.rechargeRatePct, gptTopupRatePct: draft.gptTopupRatePct, attributionDays: draft.attributionDays, mode: draft.mode, customCode: draft.customCode || undefined, reason: draft.reason.trim() });
    setMessage(result.ok ? `${item.applicantName} 已通过，合作密钥只显示一次` : result.reason);
    if (result.ok) { setOneTimeKey({ label: `${item.applicantName} · 专属码 ${result.refCode}`, key: result.plainKey }); await refreshAgents(); }
  };
  const rejectApplication = async (item: Application) => {
    const reason = applicationDraft(item).reason.trim();
    if (!reason) { setMessage("拒绝申请前请填写审核原因"); return; }
    const result = await api.adminRejectAgentApplication({ applicationId: item.id, reason });
    setMessage(result.ok ? `${item.applicantName} 已拒绝` : result.reason);
    if (result.ok) await refreshAgents();
  };

  const mainTabs: Array<{ key: MainSection; label: string; count?: number }> = [
    { key: "archives", label: "合作档案" },
    { key: "finance", label: "财务汇总" },
    { key: "applications", label: "申请审核", count: applications.filter((item) => item.status === "pending").length },
    { key: "history", label: "处理记录" },
    { key: "recruiting", label: "招募设置" },
  ];

  if (agentsQ.isPending || v2Q.isPending) return <div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-6 text-[13px] text-white/60">正在加载合作伙伴资料…</div>;
  if (agentsQ.isError || v2Q.isError || agentsQ.data?.ok === false) return <div role="alert" className="rounded-[18px] border border-red-400/30 bg-red-500/10 p-5 text-[13px] text-red-100">合作伙伴资料加载失败，请刷新后重试。</div>;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="font-display text-[26px] font-black">合作伙伴</h1><p className="mt-1 text-[12.5px] text-white/50">先找人，再看钱和设置。档案页默认打开。</p></div>
        {section === "archives" && !selectedAgent ? <button type="button" onClick={() => setShowCreate(true)} className={primaryClass} style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新增合作伙伴</button> : null}
      </div>
      <div className="mt-4 flex flex-wrap gap-2 border-b border-white/10 pb-3" role="tablist" aria-label="合作管理栏目">
        {mainTabs.map((tab) => <button key={tab.key} type="button" role="tab" aria-selected={section === tab.key} onClick={() => { setSection(tab.key); setSelectedAgentId(null); }} className={`rounded-full px-4 py-2 text-[12px] font-black ${section === tab.key ? "text-black" : "border border-white/15 text-white/65"}`} style={section === tab.key ? { background: GOLD_HI } : undefined}>{tab.label}{tab.count ? ` ${tab.count}` : ""}</button>)}
      </div>
      {message ? <p role="status" aria-live="polite" className="mt-3 rounded-[12px] border border-white/10 bg-white/[0.05] px-4 py-3 text-[12.5px] font-bold text-white/85">{message}</p> : null}

      {section === "archives" && selectedAgent ? (
        <AgentDetail agent={selectedAgent} meta={selectedMeta} tab={detailTab} setTab={setDetailTab} profileDraft={profileDraft} setProfileDraft={setProfileDraft} brandDraft={brandDraft} setBrandDraft={setBrandDraft} brandLogo={brandLogo} setBrandLogo={setBrandLogo} agentNumber={agentNumber} setAgentNumber={setAgentNumber} customCode={customCode} setCustomCode={setCustomCode} childShareDrafts={childShareDrafts} setChildShareDrafts={setChildShareDrafts} agents={agents} v2Agents={v2Q.data?.agents ?? []} busy={busy} onBack={() => setSelectedAgentId(null)} onMessage={setMessage} onRefresh={refreshAgents} onSaveProfile={saveProfile} onSaveBrand={saveBrand} onCopy={copyText} onConfirm={setConfirm} onKey={setOneTimeKey} onArchive={() => archiveAgents([selectedAgent.id], selectedAgent.name)} onRestore={() => void restoreAgent(selectedAgent)} onDelete={() => void deleteAgent(selectedAgent)} />
      ) : null}

      {section === "archives" && !selectedAgent ? (
        <section className="mt-5">
          <label className="block"><span className="mb-2 block text-[12px] font-black text-white/70">快速找合作伙伴</span><input aria-label="搜索合作伙伴姓名专属码联系方式或邮箱" type="search" value={agentSearch} onChange={(event) => setAgentSearch(event.target.value)} placeholder="输入姓名 专属码 联系方式或邮箱" className="w-full rounded-[16px] border-2 bg-black/35 px-4 py-4 text-[15px] font-semibold text-white placeholder:text-white/30" style={{ borderColor: "rgba(201,162,39,0.55)" }} /></label>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <select aria-label="按合作伙伴类型筛选" value={agentType} onChange={(event) => setAgentType(event.target.value as "all" | "1" | "2")} className={inputClass}><option value="all">全部类型</option><option value="1">一级合作伙伴</option><option value="2">二级合作伙伴</option></select>
            <select aria-label="按合作伙伴状态筛选" value={agentStatus} onChange={(event) => setAgentStatus(event.target.value)} className={inputClass}><option value="all">全部状态</option><option value="approved">已通过</option><option value="pending">待审核</option><option value="disabled">已冻结</option><option value="rejected">已拒绝</option><option value="archived">已归档（{archivedCount}）</option></select>
          </div>
          {agentStatus === "archived" ? <p className="mt-3 rounded-[12px] border border-white/10 bg-white/[0.04] px-4 py-3 text-[12px] text-white/60">这里是归档的合作伙伴：不能登录，链接不认，记录都在。点「恢复」回到归档前的状态；从没用过的合作伙伴可以在详情里彻底删除。</p> : (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="全选本页合作伙伴" checked={pagedAgents.length > 0 && pagedAgents.every((agent) => checkedAgentIds.includes(agent.id))} onChange={(event) => setCheckedAgentIds((current) => event.target.checked ? [...new Set([...current, ...pagedAgents.map((agent) => agent.id)])] : current.filter((id) => !pagedAgents.some((agent) => agent.id === id)))} /> 全选本页</label>
              <button type="button" disabled={busy || checkedAgentIds.length === 0} onClick={() => archiveAgents(checkedAgentIds, `共 ${checkedAgentIds.length} 个合作伙伴：${agents.filter((agent) => checkedAgentIds.includes(agent.id)).map((agent) => agent.name).slice(0, 10).join("、")}${checkedAgentIds.length > 10 ? " 等" : ""}`)} className={secondaryClass}>{checkedAgentIds.length > 0 ? `归档所选（${checkedAgentIds.length}）` : "归档所选"}</button>
            </div>
          )}
          <div className="mt-4 overflow-hidden rounded-[18px] border border-white/10 bg-white/[0.035]">
            <div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[900px] text-left"><thead className="bg-black/25 text-[11px] text-white/45"><tr>{agentStatus === "archived" ? null : <th className="w-10 px-4 py-3"><span className="sr-only">选择</span></th>}<th className="px-4 py-3">姓名</th><th className="px-4 py-3">专属码</th><th className="px-4 py-3">类型</th><th className="px-4 py-3">状态</th><th className="px-4 py-3 text-right">累计销售额</th><th className="px-4 py-3 text-right">本月佣金</th><th className="px-4 py-3 text-right">操作</th></tr></thead><tbody>{pagedAgents.map((agent) => { const meta = v2Q.data?.agents.find((row) => row.id === agent.id); const month = agent.monthly.find((row) => row.month === currentMonth()); return <tr key={agent.id} className="border-t border-white/[0.07]">{agentStatus === "archived" ? null : <td className="px-4 py-3"><input type="checkbox" aria-label={`选择合作伙伴 ${agent.name}`} checked={checkedAgentIds.includes(agent.id)} onChange={(event) => toggleChecked(agent.id, event.target.checked)} /></td>}<td className="px-4 py-3"><p className="text-[13px] font-black text-white">{agent.name}</p><p className="mt-0.5 text-[10.5px] text-white/40">ID {agent.agentNumber}</p></td><td className="px-4 py-3 text-[12px] font-bold" style={{ color: GOLD_HI }}>{agent.refCode}</td><td className="px-4 py-3 text-[12px] text-white/65">{meta?.level === 2 ? "二级合作伙伴" : "一级合作伙伴"}</td><td className="px-4 py-3"><StatusBadge status={agentListStatus(agent)} /></td><td className="px-4 py-3 text-right text-[12.5px] font-bold text-white">{money(agent.totalSales)}</td><td className="px-4 py-3 text-right text-[12.5px] font-bold text-white">{money(month?.commission ?? 0)}</td><td className="px-4 py-3 text-right"><div className="flex justify-end gap-2">{agent.archivedAt != null ? <button type="button" disabled={busy} onClick={() => void restoreAgent(agent)} className={secondaryClass}>恢复</button> : null}<button type="button" onClick={() => openAgent(agent.id)} className={secondaryClass}>查看详情</button></div></td></tr>; })}</tbody></table></div>
            <div className="divide-y divide-white/[0.07] md:hidden">{pagedAgents.map((agent) => { const meta = v2Q.data?.agents.find((row) => row.id === agent.id); const month = agent.monthly.find((row) => row.month === currentMonth()); return <div key={agent.id} className="p-4"><div className="flex items-start justify-between gap-3"><div className="flex items-start gap-3">{agentStatus === "archived" ? null : <input type="checkbox" className="mt-1" aria-label={`选择合作伙伴 ${agent.name}`} checked={checkedAgentIds.includes(agent.id)} onChange={(event) => toggleChecked(agent.id, event.target.checked)} />}<div><p className="text-[14px] font-black text-white">{agent.name}</p><p className="mt-1 text-[11px] text-white/45">专属码 {agent.refCode} · ID {agent.agentNumber}</p></div></div><StatusBadge status={agentListStatus(agent)} /></div><div className="mt-3 grid grid-cols-2 gap-3 text-[11px]"><div><p className="text-white/40">类型</p><p className="mt-1 font-bold text-white/80">{meta?.level === 2 ? "二级合作伙伴" : "一级合作伙伴"}</p></div><div><p className="text-white/40">本月佣金</p><p className="mt-1 font-bold text-white">{money(month?.commission ?? 0)}</p></div><div><p className="text-white/40">累计销售额</p><p className="mt-1 font-bold text-white">{money(agent.totalSales)}</p></div><div className="flex flex-wrap justify-end gap-2 self-end">{agent.archivedAt != null ? <button type="button" disabled={busy} onClick={() => void restoreAgent(agent)} className={secondaryClass}>恢复</button> : null}<button type="button" onClick={() => openAgent(agent.id)} className={secondaryClass}>查看详情</button></div></div></div>; })}</div>
            {pagedAgents.length === 0 ? <p className="px-4 py-10 text-center text-[12.5px] text-white/45">没有找到匹配的合作伙伴</p> : null}
          </div>
          <Pagination page={agentPage} total={filteredAgents.length} onChange={setAgentPage} />
        </section>
      ) : null}

      {section === "finance" ? (
        <section className="mt-5">
          <div className="grid gap-3 sm:grid-cols-3"><Metric label="本月总销售额" value={money(financeTotals.sales)} /><Metric label="本月总佣金" value={money(financeTotals.commission)} /><Metric label="待结算总数" value={money(financeTotals.pending)} /></div>
          <div className="mt-4 grid gap-2 sm:grid-cols-3"><Field label="月份"><input aria-label="财务月份" type="month" value={financeMonth} onChange={(event) => setFinanceMonth(event.target.value)} className={inputClass} /></Field><Field label="合作伙伴类型"><select aria-label="财务合作伙伴类型" value={financeType} onChange={(event) => setFinanceType(event.target.value as "all" | "1" | "2")} className={inputClass}><option value="all">全部类型</option><option value="1">一级合作伙伴</option><option value="2">二级合作伙伴</option></select></Field><Field label="搜索姓名"><input aria-label="财务搜索合作伙伴姓名" type="search" value={financeSearch} onChange={(event) => setFinanceSearch(event.target.value)} placeholder="输入合作伙伴姓名" className={inputClass} /></Field></div>
          <div className="mt-4 overflow-hidden rounded-[18px] border border-white/10 bg-white/[0.035]"><div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[940px] text-left"><thead className="bg-black/25 text-[11px] text-white/45"><tr><th className="px-4 py-3">合作伙伴姓名</th><th className="px-4 py-3">专属码</th><th className="px-4 py-3 text-right">本月销售额</th><th className="px-4 py-3 text-right">本月佣金</th><th className="px-4 py-3 text-right">待结算佣金</th><th className="px-4 py-3 text-right">累计已结算</th><th className="px-4 py-3 text-right">操作</th></tr></thead><tbody>{pagedFinance.map(({ agent, sales, commission }) => <tr key={agent.id} className="border-t border-white/[0.07]"><td className="px-4 py-3 text-[13px] font-black">{agent.name}</td><td className="px-4 py-3 text-[12px]" style={{ color: GOLD_HI }}>{agent.refCode}</td><td className="px-4 py-3 text-right text-[12.5px]">{money(sales)}</td><td className="px-4 py-3 text-right text-[12.5px]">{money(commission)}</td><td className="px-4 py-3 text-right text-[12.5px]">{money(agent.pendingSettlement)}</td><td className="px-4 py-3 text-right text-[12.5px]">{money(agent.settledTotal)}</td><td className="px-4 py-3 text-right"><button type="button" onClick={() => openAgent(agent.id, "settlements")} className={secondaryClass}>看明细</button></td></tr>)}</tbody></table></div><div className="divide-y divide-white/[0.07] md:hidden">{pagedFinance.map(({ agent, sales, commission }) => <div key={agent.id} className="p-4"><div className="flex items-center justify-between gap-2"><p className="font-black">{agent.name}</p><span className="text-[11px]" style={{ color: GOLD_HI }}>{agent.refCode}</span></div><div className="mt-3 grid grid-cols-2 gap-3 text-[11px]"><FinanceValue label="本月销售额" value={money(sales)} /><FinanceValue label="本月佣金" value={money(commission)} /><FinanceValue label="待结算佣金" value={money(agent.pendingSettlement)} /><FinanceValue label="累计已结算" value={money(agent.settledTotal)} /></div><button type="button" onClick={() => openAgent(agent.id, "settlements")} className={`${secondaryClass} mt-3 w-full`}>看明细</button></div>)}</div>{pagedFinance.length === 0 ? <p className="px-4 py-10 text-center text-[12px] text-white/45">没有匹配的财务记录</p> : null}</div>
          <Pagination page={financePage} total={financeRows.length} onChange={setFinancePage} />
        </section>
      ) : null}

      {section === "applications" ? <ApplicationsPanel rows={pagedApplications} total={filteredApplications.length} page={applicationPage} setPage={setApplicationPage} search={applicationSearch} setSearch={setApplicationSearch} status={applicationStatus} setStatus={setApplicationStatus} getDraft={applicationDraft} updateDraft={updateApplicationDraft} onApprove={(item) => setConfirm({ title: "确认通过合作申请", detail: `${item.applicantName}\n通过后会立即创建合作伙伴并生成一次性密钥。`, actionLabel: "确认通过", run: () => approveApplication(item) })} onReject={(item) => setConfirm({ title: "确认拒绝合作申请", detail: `${item.applicantName}\n拒绝原因会写入处理记录。`, actionLabel: "确认拒绝", tone: "danger", run: () => rejectApplication(item) })} /> : null}

      {section === "history" ? <HistoryPanel rows={pagedHistory} total={historyRows.length} page={historyPage} setPage={setHistoryPage} search={historySearch} setSearch={setHistorySearch} type={historyType} setType={setHistoryType} /> : null}

      {section === "recruiting" ? <RecruitingPanel draft={recruitDraft} setDraft={setRecruitDraft} posterFile={posterFile} setPosterFile={setPosterFile} posterUrl={settingsQ.data?.settings.agent_poster_url ?? ""} busy={busy} onSave={async () => { setBusy(true); try { const pairs: Array<[string, string]> = [["black_gold_price_ratio", recruitDraft.blackGold], ["black_gold_price_ratio_gpt", recruitDraft.blackGoldGpt], ["promo_card_enabled", recruitDraft.enabled], ["promo_card_text", recruitDraft.text], ["promo_card_subtext", recruitDraft.subtext], ["promo_card_link", recruitDraft.link]]; for (const [key, value] of pairs) { const result = await api.adminUpdateSetting({ key, value }); if (!result.ok) { setMessage(result.reason); return; } } setMessage("招募设置已保存"); await qc.invalidateQueries({ queryKey: ["admin-paysettings"] }); } finally { setBusy(false); } }} onUpload={async () => { if (!posterFile) { setMessage("请先选择海报图片"); return; } setBusy(true); try { const dataBase64 = await fileToBase64(posterFile); const result = await api.adminUploadAgentPoster({ mime: posterFile.type, dataBase64, publicBaseUrl: window.location.origin }); setMessage(result.ok ? "招募海报已上传" : result.reason); if (result.ok) { setPosterFile(null); await qc.invalidateQueries({ queryKey: ["admin-paysettings"] }); } } finally { setBusy(false); } }} /> : null}

      {showCreate ? <CreateAgentDialog draft={createDraft} setDraft={setCreateDraft} busy={busy} onClose={() => setShowCreate(false)} onSave={async () => { setBusy(true); try { const result = await api.adminUpsertAgent({ name: createDraft.name, contact: createDraft.contact, customDomain: "", notes: "", goodsRatePct: createDraft.goodsRatePct, openCardRatePct: createDraft.openCardRatePct, rechargeRatePct: createDraft.rechargeRatePct, gptTopupRatePct: createDraft.gptTopupRatePct, attributionDays: 30, status: "approved" }); setMessage(result.ok ? "合作伙伴已创建，密钥只显示一次" : result.reason); if (result.ok) { setOneTimeKey({ label: createDraft.name, key: result.plainKey }); setShowCreate(false); setCreateDraft({ name: "", contact: "", goodsRatePct: 10, openCardRatePct: 0, rechargeRatePct: 0, gptTopupRatePct: 3 }); await refreshAgents(); } } finally { setBusy(false); } }} /> : null}

      {confirm ? <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/75 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label={confirm.title}><div className="w-full max-w-md rounded-[22px] border border-white/15 bg-[#121316] p-5"><h2 className="font-display text-[18px] font-black">{confirm.title}</h2><p className="mt-2 whitespace-pre-line text-[12.5px] leading-relaxed text-white/60">{confirm.detail}</p><div className="mt-5 grid grid-cols-2 gap-2"><button type="button" onClick={() => setConfirm(null)} className={secondaryClass}>取消</button><button type="button" disabled={busy} onClick={() => void runConfirmed()} className={primaryClass} style={{ background: confirm.tone === "danger" ? "#ef4444" : GOLD_HI }}>{confirm.actionLabel}</button></div></div></div> : null}
      {oneTimeKey ? <div className="fixed inset-0 z-[130] flex items-end justify-center bg-black/80 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="一次性合作密钥"><div className="w-full max-w-lg rounded-[22px] border-2 bg-[#101217] p-5" style={{ borderColor: GOLD }}><h2 className="font-display text-[19px] font-black" style={{ color: GOLD_HI }}>合作伙伴登录密钥 · 只显示这一次</h2><p className="mt-2 text-[12px] text-white/60">{oneTimeKey.label}。现在复制并交给合作伙伴本人。关闭后只能重置。</p><code className="mt-4 block select-all break-all rounded-[12px] bg-black/60 p-3 text-[14px] font-bold text-white">{oneTimeKey.key}</code><div className="mt-4 grid grid-cols-2 gap-2"><button type="button" onClick={() => void copyText(oneTimeKey.key, "密钥")} className={primaryClass} style={{ background: GOLD_HI }}>复制密钥</button><button type="button" onClick={() => setOneTimeKey(null)} className={secondaryClass}>我已保存</button></div></div></div> : null}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-[16px] border border-white/10 bg-white/[0.045] p-4"><p className="text-[11px] font-bold text-white/45">{label}</p><p className="mt-2 text-[22px] font-black text-white">{value}</p></div>;
}
function FinanceValue({ label, value }: { label: string; value: string }) { return <div><p className="text-white/40">{label}</p><p className="mt-1 font-bold text-white">{value}</p></div>; }

function AgentDetail({ agent, meta, tab, setTab, profileDraft, setProfileDraft, brandDraft, setBrandDraft, brandLogo, setBrandLogo, agentNumber, setAgentNumber, customCode, setCustomCode, childShareDrafts, setChildShareDrafts, agents, v2Agents, busy, onBack, onMessage, onRefresh, onSaveProfile, onSaveBrand, onCopy, onConfirm, onKey, onArchive, onRestore, onDelete }: {
  agent: Agent;
  meta: Awaited<ReturnType<typeof api.adminAgentV2Overview>>["agents"][number] | undefined;
  tab: DetailTab;
  setTab: (tab: DetailTab) => void;
  profileDraft: { name: string; contact: string; email: string; customDomain: string; notes: string; goodsRatePct: number; openCardRatePct: number; rechargeRatePct: number; gptTopupRatePct: number; attributionDays: number };
  setProfileDraft: Dispatch<SetStateAction<{ name: string; contact: string; email: string; customDomain: string; notes: string; goodsRatePct: number; openCardRatePct: number; rechargeRatePct: number; gptTopupRatePct: number; attributionDays: number }>>;
  brandDraft: { storeName: string; contact: string; color: string };
  setBrandDraft: Dispatch<SetStateAction<{ storeName: string; contact: string; color: string }>>;
  brandLogo: File | null;
  setBrandLogo: (file: File | null) => void;
  agentNumber: string;
  setAgentNumber: (value: string) => void;
  customCode: string;
  setCustomCode: (value: string) => void;
  childShareDrafts: Record<number, string>;
  setChildShareDrafts: Dispatch<SetStateAction<Record<number, string>>>;
  agents: Agent[];
  v2Agents: Awaited<ReturnType<typeof api.adminAgentV2Overview>>["agents"];
  busy: boolean;
  onBack: () => void;
  onMessage: (message: string) => void;
  onRefresh: () => Promise<unknown>;
  onSaveProfile: () => Promise<void>;
  onSaveBrand: () => Promise<void>;
  onCopy: (value: string, label: string) => Promise<void>;
  onConfirm: (value: ConfirmState) => void;
  onKey: (value: { label: string; key: string }) => void;
  onArchive: () => void;
  onRestore: () => void;
  onDelete: () => void;
}) {
  // 结算记录批量勾选：切换合作伙伴时清空已选项。
  const settlementRows = (agent.settlements ?? []) as AgentSettlementItem[];
  const [selectedSettlementIds, setSelectedSettlementIds] = useState<string[]>([]);
  useEffect(() => { setSelectedSettlementIds([]); }, [agent.id]);
  const markSettlementsSettled = () => {
    const ids = selectedSettlementIds;
    if (ids.length === 0) return;
    onConfirm({
      title: "标记已结算",
      detail: `确认将以下 ${ids.length} 张结算单标记为已结算？\n${ids.join("\n")}`,
      actionLabel: "确认标记",
      run: async () => {
        try {
          const result = await settlementRefineAdminApi.adminBatchMarkSettled({ settlementIds: ids });
          onMessage(result.ok ? `已标记 ${result.settled ?? ids.length} 张结算单为已结算` : (result.reason || "标记失败"));
          if (result.ok) { setSelectedSettlementIds([]); await onRefresh(); }
        } catch {
          onMessage("标记失败，请检查网络后重试");
        }
      },
    });
  };
  const tabs: Array<{ key: DetailTab; label: string }> = [{ key: "overview", label: "概览" }, { key: "commission", label: "分成设置" }, { key: "brand", label: "品牌设置" }, { key: "children", label: "下级管理" }, { key: "settlements", label: "结算记录" }];
  const children = v2Agents.filter((row) => row.parentAgentId === agent.id);
  const displayLink = agent.link; // the server works out own domain / parent path / main site
  return (
    <section className="mt-5">
      <button type="button" onClick={onBack} className={secondaryClass}>返回合作档案</button>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h2 className="font-display text-[22px] font-black">{agent.name}</h2><StatusBadge status={agentListStatus(agent)} /></div><p className="mt-1 text-[11.5px] text-white/45">专属码 {agent.refCode} · ID {agent.agentNumber} · {meta?.level === 2 ? "二级合作伙伴" : "一级合作伙伴"} · {tierLabel(agent.tier)}</p></div><button type="button" onClick={() => void onCopy(displayLink, "专属链接")} className={secondaryClass}>复制专属链接</button></div>
      <div className="mt-4 flex flex-wrap gap-2 border-b border-white/10 pb-3" role="tablist" aria-label="合作伙伴详情"><>{tabs.map((item) => <button key={item.key} type="button" role="tab" aria-selected={tab === item.key} onClick={() => setTab(item.key)} className={`rounded-full px-3.5 py-2 text-[11.5px] font-black ${tab === item.key ? "text-black" : "border border-white/15 text-white/65"}`} style={tab === item.key ? { background: GOLD_HI } : undefined}>{item.label}</button>)}</></div>

      {tab === "overview" ? <div className="mt-4 space-y-4"><div className="grid gap-3 sm:grid-cols-4"><Metric label="累计销售额" value={money(agent.totalSales)} /><Metric label="累计佣金" value={money(agent.commissionAccrued)} /><Metric label="累计点击" value={String(agent.clicks)} /><Metric label="归因订单" value={String(agent.attributedOrders)} /></div><div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4"><dl className="grid gap-3 text-[12px] sm:grid-cols-2"><div><dt className="text-white/40">联系方式</dt><dd className="mt-1 font-bold text-white/80">{agent.contact || "未填写"}</dd></div><div><dt className="text-white/40">登录邮箱</dt><dd className="mt-1 break-all font-bold text-white/80">{agent.email || "未填写"}</dd></div><div><dt className="text-white/40">店铺推特（Twitter）</dt><dd className="mt-1 break-all font-bold text-white/80">{agent.brandTwitter || "未填写"}</dd></div><div><dt className="text-white/40">店铺 QQ</dt><dd className="mt-1 break-all font-bold text-white/80">{agent.brandQq || "未填写"}</dd></div><div><dt className="text-white/40">店铺邮箱（Email）</dt><dd className="mt-1 break-all font-bold text-white/80">{agent.brandEmail || "未填写"}</dd></div><div><dt className="text-white/40">密钥状态</dt><dd className="mt-1 font-bold text-white/80">{agent.keyStatus}</dd></div><div><dt className="text-white/40">链接状态</dt><dd className="mt-1 font-bold text-white/80">{agent.linkEnabled ? "已开启" : "已关闭"}</dd></div></dl><div className="mt-4 grid gap-3 sm:grid-cols-[160px_auto]"><Field label="4 位数 ID"><input aria-label="合作伙伴4位数ID" inputMode="numeric" maxLength={4} value={agentNumber} onChange={(event) => setAgentNumber(event.target.value.replace(/\D/g, "").slice(0, 4))} className={inputClass} /></Field><button type="button" disabled={busy} onClick={() => void (async () => { const value = Number(agentNumber); if (value < 1000 || value > 9999) { onMessage("4 位数 ID 必须是 1000 到 9999"); return; } const result = await api.adminSetAgentNumber({ agentId: agent.id, agentNumber: String(value) }); onMessage(result.ok ? "4 位数 ID 已保存" : result.reason); if (result.ok) await onRefresh(); })()} className={`${primaryClass} self-end justify-self-start`} style={{ background: GOLD_HI }}>保存 ID</button></div><div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]"><Field label="登录邮箱（合作伙伴在合作伙伴登录页用它登录，不能和别的合作伙伴重复）"><input aria-label="合作伙伴登录邮箱" type="email" autoComplete="off" value={profileDraft.email} onChange={(event) => setProfileDraft((current) => ({ ...current, email: event.target.value }))} placeholder="agent@example.com" className={inputClass} /></Field><button type="button" disabled={busy || profileDraft.email.trim() === agent.email.trim()} onClick={() => void onSaveProfile()} className={`${primaryClass} self-end justify-self-start`} style={{ background: GOLD_HI }}>保存邮箱</button></div><div className="mt-4 flex flex-wrap gap-2"><button type="button" onClick={() => void (async () => { const result = await api.adminToggleAgentLink({ agentId: agent.id, enabled: agent.linkEnabled ? 0 : 1 }); onMessage(result.ok ? (agent.linkEnabled ? "专属链接已关闭" : "专属链接已开启") : result.reason); if (result.ok) await onRefresh(); })()} className={secondaryClass}>{agent.linkEnabled ? "关闭链接" : "开启链接"}</button>{agent.archivedAt != null ? <><button type="button" disabled={busy} onClick={onRestore} className={secondaryClass}>恢复合作伙伴</button><button type="button" disabled={busy} onClick={onDelete} className="rounded-full border border-red-400/50 px-4 py-2.5 text-[12px] font-bold text-red-200 disabled:opacity-40">彻底删除</button></> : agentStatusOf(agent.status) === "disabled" ? <button type="button" onClick={() => void (async () => { const result = await api.adminSetAgentStatus({ agentId: agent.id, status: "approved" }); onMessage(result.ok ? "合作伙伴已解冻" : result.reason); if (result.ok) await onRefresh(); })()} className={secondaryClass}>解冻合作伙伴</button> : <button type="button" onClick={() => onConfirm({ title: "确认冻结合作伙伴", detail: "冻结后合作伙伴无法登录。已产生的归因订单不受影响。", actionLabel: "确认冻结", tone: "danger", run: async () => { const result = await api.adminSetAgentStatus({ agentId: agent.id, status: "disabled" }); onMessage(result.ok ? "合作伙伴已冻结" : result.reason); if (result.ok) await onRefresh(); } })} className={secondaryClass}>冻结合作伙伴</button>}{agent.archivedAt == null ? <button type="button" disabled={busy} onClick={onArchive} className={secondaryClass}>归档合作伙伴</button> : null}<button type="button" onClick={() => onConfirm({ title: "确认重置合作密钥", detail: "旧密钥会立即失效。新密钥只显示一次。", actionLabel: "重置密钥", run: async () => { const result = await api.adminResetAgentKey({ agentId: agent.id, reason: "管理员在合作伙伴详情页重置" }); onMessage(result.ok ? "合作密钥已重置" : result.reason); if (result.ok) onKey({ label: agent.name, key: result.plainKey }); } })} className={secondaryClass}>重置密钥</button></div><div className="mt-4 grid gap-3 sm:grid-cols-[160px_auto]"><Field label="新三位专属码"><input aria-label="新三位专属码" inputMode="numeric" maxLength={3} value={customCode} onChange={(event) => setCustomCode(event.target.value.replace(/\D/g, "").slice(0, 3))} placeholder="例如 777" className={inputClass} /></Field><div className="flex flex-wrap items-end gap-2"><button type="button" onClick={() => void (async () => { const result = await api.adminAssignAgentCode({ agentId: agent.id, mode: "custom", customCode }); onMessage(result.ok ? `专属码已改为 ${result.code}` : result.reason); if (result.ok) await onRefresh(); })()} className={secondaryClass}>保存专属码</button><button type="button" onClick={() => void (async () => { const result = await api.adminAssignAgentCode({ agentId: agent.id, mode: "random" }); onMessage(result.ok ? `已生成新专属码 ${result.code}` : result.reason); if (result.ok) await onRefresh(); })()} className={secondaryClass}>随机换码</button></div></div></div></div> : null}

      {tab === "commission" ? <div className="mt-4 rounded-[18px] border border-white/10 bg-white/[0.04] p-4"><div className="grid gap-3 sm:grid-cols-2"><Field label="商品分成 %"><input aria-label="商品分成" type="number" min={0} max={100} value={profileDraft.goodsRatePct} onChange={(event) => setProfileDraft((current) => ({ ...current, goodsRatePct: Number(event.target.value) }))} className={inputClass} /></Field><Field label="开卡分成 %"><input aria-label="开卡分成" type="number" min={0} max={100} value={profileDraft.openCardRatePct} onChange={(event) => setProfileDraft((current) => ({ ...current, openCardRatePct: Number(event.target.value) }))} className={inputClass} /></Field><Field label="充值分成 %"><input aria-label="充值分成" type="number" min={0} max={100} value={profileDraft.rechargeRatePct} onChange={(event) => setProfileDraft((current) => ({ ...current, rechargeRatePct: Number(event.target.value) }))} className={inputClass} /></Field><Field label="GPT 代充分成 %"><input aria-label="GPT代充分成" type="number" min={0} max={100} step={0.1} value={profileDraft.gptTopupRatePct} onChange={(event) => setProfileDraft((current) => ({ ...current, gptTopupRatePct: Number(event.target.value) }))} className={inputClass} /></Field><Field label="归因时长"><select aria-label="归因时长" value={profileDraft.attributionDays} onChange={(event) => setProfileDraft((current) => ({ ...current, attributionDays: Number(event.target.value) }))} className={inputClass}><option value={30}>30 天</option><option value={90}>90 天</option><option value={180}>180 天</option><option value={36500}>永久</option></select></Field></div><p className="mt-3 text-[11px] leading-relaxed text-white/40">新费率只影响之后产生的订单。历史佣金继续按原快照结算。</p><button type="button" disabled={busy} onClick={() => void onSaveProfile()} className={`${primaryClass} mt-4`} style={{ background: GOLD_HI }}>保存分成设置</button></div> : null}

      {tab === "brand" ? meta?.level === 2 ? <div className="mt-4 rounded-[18px] border border-white/10 bg-white/[0.04] p-5 text-[12.5px] text-white/60">二级合作伙伴沿用上级合作伙伴的品牌设置。请到上级合作档案修改。</div> : <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_220px]"><div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4"><div className="grid gap-3 sm:grid-cols-2"><Field label="合作伙伴姓名"><input aria-label="合作伙伴姓名" value={profileDraft.name} onChange={(event) => setProfileDraft((current) => ({ ...current, name: event.target.value }))} className={inputClass} /></Field><Field label="联系方式"><input aria-label="合作伙伴联系方式" value={profileDraft.contact} onChange={(event) => setProfileDraft((current) => ({ ...current, contact: event.target.value }))} className={inputClass} /></Field><Field label="店名"><input aria-label="合作伙伴店名" value={brandDraft.storeName} onChange={(event) => setBrandDraft((current) => ({ ...current, storeName: event.target.value }))} className={inputClass} /></Field><Field label="店铺联系信息"><input aria-label="店铺联系信息" value={brandDraft.contact} onChange={(event) => setBrandDraft((current) => ({ ...current, contact: event.target.value }))} className={inputClass} /></Field><Field label="品牌主色"><input aria-label="品牌主色" type="color" value={brandDraft.color} onChange={(event) => setBrandDraft((current) => ({ ...current, color: event.target.value }))} className="mt-1 h-11 w-full rounded-[12px] border border-white/15 bg-black/40 p-1" /></Field><Field label="自定义域名"><input aria-label="自定义域名" value={profileDraft.customDomain} readOnly placeholder="没有" className={`${inputClass} opacity-70`} /><button type="button" onClick={() => window.dispatchEvent(new CustomEvent("sa-admin-goto", { detail: "agentdomains" }))} className="mt-1 text-[11.5px] font-bold" style={{ color: GOLD_HI }}>到「合作伙伴域名」添加或停用 →</button></Field><Field label="内部备注"><textarea aria-label="合作伙伴内部备注" rows={4} value={profileDraft.notes} onChange={(event) => setProfileDraft((current) => ({ ...current, notes: event.target.value }))} className={`${inputClass} resize-y sm:col-span-2`} /></Field><Field label="Logo 图片"><input aria-label="选择合作伙伴Logo" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => setBrandLogo(event.target.files?.[0] ?? null)} className={inputClass} /></Field></div><div className="mt-4 flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => void onSaveProfile()} className={secondaryClass}>保存档案资料</button><button type="button" disabled={busy} onClick={() => void onSaveBrand()} className={primaryClass} style={{ background: GOLD_HI }}>保存品牌设置</button></div></div><div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4"><p className="text-[11px] font-bold text-white/45">品牌预览</p><div className="mt-3 flex items-center gap-3"><div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-[12px] bg-black/40">{brandLogo ? <img src={URL.createObjectURL(brandLogo)} alt="待上传Logo预览" className="h-full w-full object-cover" /> : agent.brandLogoUrl ? <img src={agent.brandLogoUrl} alt={`${brandDraft.storeName} Logo`} className="h-full w-full object-cover" /> : <span className="text-[18px] font-black" style={{ color: brandDraft.color }}>{brandDraft.storeName.slice(0, 1) || "店"}</span>}</div><div><p className="font-black">{brandDraft.storeName || agent.name}</p><p className="mt-1 text-[11px] text-white/45">{brandDraft.contact || "未填写联系信息"}</p></div></div><div className="mt-4 h-2 rounded-full" style={{ background: brandDraft.color }} /></div></div> : null}

      {tab === "children" ? <div className="mt-4 rounded-[18px] border border-white/10 bg-white/[0.04] p-4">{meta?.level === 2 ? <p className="text-[12.5px] text-white/55">二级合作伙伴没有下级管理权限。</p> : children.length === 0 ? <p className="text-[12.5px] text-white/55">暂无下级合作伙伴。</p> : <div className="space-y-2">{children.map((child) => { const childAgent = agents.find((row) => row.id === child.id); return <div key={child.id} className="grid gap-3 rounded-[14px] border border-white/[0.08] bg-black/20 p-3 sm:grid-cols-[minmax(0,1fr)_150px_auto] sm:items-end"><div><p className="text-[13px] font-black">{child.name}</p><p className="mt-1 text-[11px] text-white/45">专属码 {child.refCode} · ID {child.agentNumber} · {childAgent?.contact || "无联系方式"}</p></div><Field label="二级分成 %"><input aria-label={`${child.name}二级分成`} type="number" min={0} step={0.1} value={childShareDrafts[child.id] ?? String(child.sharePct)} onChange={(event) => setChildShareDrafts((current) => ({ ...current, [child.id]: event.target.value }))} className={inputClass} /></Field><button type="button" onClick={() => void (async () => { const result = await api.adminSetChildShare({ childId: child.id, sharePercent: String(Number(childShareDrafts[child.id] ?? child.sharePct)) }); onMessage(result.ok ? `${child.name} 的二级分成已保存` : result.reason); if (result.ok) await onRefresh(); })()} className={secondaryClass}>保存</button></div>; })}</div>}</div> : null}

      {tab === "settlements" ? <div className="mt-4"><div className="grid gap-3 sm:grid-cols-3"><Metric label="待结算佣金" value={money(agent.pendingSettlement)} /><Metric label="累计已结算" value={money(agent.settledTotal)} /><Metric label="结算记录" value={`${settlementRows.length} 笔`} /></div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="全选结算单" checked={settlementRows.length > 0 && selectedSettlementIds.length === settlementRows.length} onChange={(e) => setSelectedSettlementIds(e.target.checked ? settlementRows.map((item) => item.id) : [])} /> 全选</label><button type="button" disabled={busy || selectedSettlementIds.length === 0} onClick={markSettlementsSettled} className={`${primaryClass} text-black disabled:opacity-40`} style={{ background: GOLD_HI }}>{selectedSettlementIds.length > 0 ? `标记已结算（${selectedSettlementIds.length}）` : "标记已结算"}</button></div>
        <div className="mt-3 space-y-2">{settlementRows.map((item) => {
          const phase = settlementPhaseOf(item);
          const selected = selectedSettlementIds.includes(item.id);
          return <div key={item.id} className="rounded-[14px] border border-white/[0.08] bg-white/[0.035] p-4">
            <div className="flex flex-wrap items-center gap-3"><input type="checkbox" aria-label={`选择结算单 ${item.id}`} checked={selected} onChange={(e) => setSelectedSettlementIds((current) => e.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} /><div className="min-w-0 flex-1"><p className="text-[12.5px] font-black">{item.weekKey || (item.periodStart ? `${new Date(item.periodStart).toLocaleDateString()} 至 ${new Date(item.periodEnd).toLocaleDateString()}` : item.id)}</p><p className="mt-1 text-[10.5px] text-white/40">{item.id} · 创建于 {new Date(item.createdAt).toLocaleString()}</p></div><div className="flex items-center gap-3"><p className="text-[14px] font-black">{money(item.commission)}</p><SettlementPhaseBadge phase={phase} /></div></div>
            <dl className="mt-3 grid gap-2 border-t border-white/[0.07] pt-3 text-[11.5px] sm:grid-cols-2"><div><dt className="text-white/40">确认时间</dt><dd className="mt-0.5 font-bold text-white/80">{formatSettlementTime(item.confirmedAt)}</dd></div><div><dt className="text-white/40">自动确认</dt><dd className="mt-0.5 font-bold text-white/80">{item.autoConfirmed ? "是" : "否"}</dd></div><div><dt className="text-white/40">结算方式</dt><dd className="mt-0.5 font-bold text-white/80">{item.payoutMethod || "—"}</dd></div><div><dt className="text-white/40">收款账户</dt><dd className="mt-0.5 break-all font-bold text-white/80">{item.payoutAccount || "—"}</dd></div></dl>
          </div>;
        })}{settlementRows.length === 0 ? <p className="rounded-[16px] border border-dashed border-white/15 px-4 py-8 text-center text-[12px] text-white/45">暂无结算记录</p> : null}</div></div> : null}
    </section>
  );
}

function ApplicationsPanel({ rows, total, page, setPage, search, setSearch, status, setStatus, getDraft, updateDraft, onApprove, onReject }: { rows: Application[]; total: number; page: number; setPage: (page: number) => void; search: string; setSearch: (value: string) => void; status: string; setStatus: (value: string) => void; getDraft: (item: Application) => ApplicationDraft; updateDraft: (item: Application, patch: Partial<ApplicationDraft>) => void; onApprove: (item: Application) => void; onReject: (item: Application) => void }) {
  return <section className="mt-5"><div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_180px]"><input aria-label="搜索合作申请" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索姓名 联系方式 邮箱或申请号" className={inputClass} /><select aria-label="申请状态筛选" value={status} onChange={(event) => setStatus(event.target.value)} className={inputClass}><option value="all">全部状态</option><option value="pending">待审核</option><option value="approved">已通过</option><option value="rejected">已拒绝</option></select></div><div className="mt-4 space-y-3">{rows.map((item) => { const draft = getDraft(item); return <article key={item.id} className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><div className="flex flex-wrap items-center gap-2"><h3 className="text-[14px] font-black">{item.applicantName}</h3><StatusBadge status={item.status} /><ThresholdBadge answer={item.thresholdAnswer} /></div><p className="mt-1 text-[11px] text-white/45">{item.id} · {new Date(item.createdAt).toLocaleString()}</p></div><p className="text-right text-[11.5px] text-white/55">{item.email}<br />{item.contact || "未填联系方式"}</p></div><p className="mt-3 text-[12px] leading-relaxed text-white/65">推广说明：{item.channelText || "未填写"}</p>{item.status === "pending" ? <div className="mt-4 border-t border-white/10 pt-4"><div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Field label="商品分成 %"><input aria-label={`${item.id}商品分成`} type="number" min={0} max={100} value={draft.goodsRatePct} onChange={(event) => updateDraft(item, { goodsRatePct: Number(event.target.value) })} className={inputClass} /></Field><Field label="开卡分成 %"><input aria-label={`${item.id}开卡分成`} type="number" min={0} max={100} value={draft.openCardRatePct} onChange={(event) => updateDraft(item, { openCardRatePct: Number(event.target.value) })} className={inputClass} /></Field><Field label="充值分成 %"><input aria-label={`${item.id}充值分成`} type="number" min={0} max={100} value={draft.rechargeRatePct} onChange={(event) => updateDraft(item, { rechargeRatePct: Number(event.target.value) })} className={inputClass} /></Field><Field label="GPT 代充分成 %"><input aria-label={`${item.id}GPT代充分成`} type="number" min={0} max={100} step={0.1} value={draft.gptTopupRatePct} onChange={(event) => updateDraft(item, { gptTopupRatePct: Number(event.target.value) })} className={inputClass} /></Field><Field label="归因时长"><select aria-label={`${item.id}归因时长`} value={draft.attributionDays} onChange={(event) => updateDraft(item, { attributionDays: Number(event.target.value) })} className={inputClass}><option value={30}>30 天</option><option value={90}>90 天</option><option value={180}>180 天</option><option value={36500}>永久</option></select></Field><Field label="专属码方式"><select aria-label={`${item.id}专属码方式`} value={draft.mode} onChange={(event) => updateDraft(item, { mode: event.target.value as "custom" | "random" })} className={inputClass}><option value="custom">自定义</option><option value="random">随机生成</option></select></Field>{draft.mode === "custom" ? <Field label="三位专属码"><input aria-label={`${item.id}三位专属码`} value={draft.customCode} onChange={(event) => updateDraft(item, { customCode: event.target.value.replace(/\D/g, "").slice(0, 3) })} className={inputClass} /></Field> : null}</div><Field label="审核原因"><input aria-label={`${item.id}审核原因`} value={draft.reason} onChange={(event) => updateDraft(item, { reason: event.target.value })} placeholder="必填，会写入处理记录" className={inputClass} /></Field><div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => onApprove(item)} className={primaryClass} style={{ background: GOLD_HI }}>通过并生成密钥</button><button type="button" onClick={() => onReject(item)} className="rounded-full border border-red-400/50 px-4 py-2.5 text-[12px] font-bold text-red-200">拒绝</button></div></div> : null}</article>; })}{rows.length === 0 ? <p className="rounded-[16px] border border-dashed border-white/15 px-4 py-9 text-center text-[12px] text-white/45">没有匹配的申请</p> : null}</div><Pagination page={page} total={total} onChange={setPage} /></section>;
}

function HistoryPanel({ rows, total, page, setPage, search, setSearch, type, setType }: { rows: Application[]; total: number; page: number; setPage: (page: number) => void; search: string; setSearch: (value: string) => void; type: string; setType: (value: string) => void }) {
  return <section className="mt-5"><div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_180px]"><input aria-label="搜索处理记录" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索合作伙伴姓名 邮箱或申请号" className={inputClass} /><select aria-label="处理记录类型" value={type} onChange={(event) => setType(event.target.value)} className={inputClass}><option value="all">全部类型</option><option value="approved">通过申请</option><option value="rejected">拒绝申请</option></select></div><div className="mt-4 overflow-hidden rounded-[18px] border border-white/10 bg-white/[0.035]"><div className="hidden md:block"><table className="w-full text-left"><thead className="bg-black/25 text-[11px] text-white/45"><tr><th className="px-4 py-3">处理时间</th><th className="px-4 py-3">类型</th><th className="px-4 py-3">合作伙伴</th><th className="px-4 py-3">申请号</th><th className="px-4 py-3">处理说明</th></tr></thead><tbody>{rows.map((item) => <tr key={item.id} className="border-t border-white/[0.07]"><td className="px-4 py-3 text-[11.5px] text-white/60">{new Date(item.reviewedAt ?? item.createdAt).toLocaleString()}</td><td className="px-4 py-3"><StatusBadge status={item.status} /></td><td className="px-4 py-3 text-[12.5px] font-bold">{item.applicantName}</td><td className="px-4 py-3 text-[11px] text-white/50">{item.id}</td><td className="px-4 py-3 text-[11.5px] text-white/60">{item.status === "approved" ? `已创建合作伙伴 #${item.approvedAgentId ?? "—"}` : item.rejectReason || "已拒绝"}</td></tr>)}</tbody></table></div><div className="divide-y divide-white/[0.07] md:hidden">{rows.map((item) => <div key={item.id} className="p-4"><div className="flex items-center justify-between gap-2"><p className="font-black">{item.applicantName}</p><StatusBadge status={item.status} /></div><p className="mt-2 text-[11px] text-white/45">{new Date(item.reviewedAt ?? item.createdAt).toLocaleString()}</p><p className="mt-1 break-all text-[11px] text-white/45">{item.id}</p><p className="mt-2 text-[12px] text-white/65">{item.status === "approved" ? `已创建合作伙伴 #${item.approvedAgentId ?? "—"}` : item.rejectReason || "已拒绝"}</p></div>)}</div>{rows.length === 0 ? <p className="px-4 py-10 text-center text-[12px] text-white/45">没有匹配的处理记录</p> : null}</div><Pagination page={page} total={total} onChange={setPage} /></section>;
}

function RecruitingPanel({ draft, setDraft, posterFile, setPosterFile, posterUrl, busy, onSave, onUpload }: { draft: { blackGold: string; blackGoldGpt: string; enabled: string; text: string; subtext: string; link: string }; setDraft: Dispatch<SetStateAction<{ blackGold: string; blackGoldGpt: string; enabled: string; text: string; subtext: string; link: string }>>; posterFile: File | null; setPosterFile: (file: File | null) => void; posterUrl: string; busy: boolean; onSave: () => Promise<void>; onUpload: () => Promise<void> }) {
  return <section className="mt-5 grid gap-4 lg:grid-cols-2"><div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4"><h2 className="font-display text-[16px] font-black" style={{ color: GOLD_HI }}>首页引流卡片</h2><div className="mt-3 grid gap-3 sm:grid-cols-2"><Field label="是否显示"><select aria-label="引流卡片是否显示" value={draft.enabled} onChange={(event) => setDraft((current) => ({ ...current, enabled: event.target.value }))} className={inputClass}><option value="1">显示</option><option value="0">隐藏</option></select></Field><Field label="黑金合作价比例"><input aria-label="黑金合作价比例" type="number" min="0.01" max="1" step="0.01" value={draft.blackGold} onChange={(event) => setDraft((current) => ({ ...current, blackGold: event.target.value }))} className={inputClass} /></Field><Field label="GPT 商品黑金合作价比例（单独设置，0.97 = 便宜 3%）"><input aria-label="GPT 商品黑金合作价比例" type="number" min="0.01" max="1" step="0.01" value={draft.blackGoldGpt} onChange={(event) => setDraft((current) => ({ ...current, blackGoldGpt: event.target.value }))} className={inputClass} /></Field><Field label="主文字"><input aria-label="引流卡片主文字" value={draft.text} onChange={(event) => setDraft((current) => ({ ...current, text: event.target.value }))} className={inputClass} /></Field><Field label="副文字"><input aria-label="引流卡片副文字" value={draft.subtext} onChange={(event) => setDraft((current) => ({ ...current, subtext: event.target.value }))} className={inputClass} /></Field><Field label="链接"><input aria-label="引流卡片链接" value={draft.link} onChange={(event) => setDraft((current) => ({ ...current, link: event.target.value }))} className={inputClass} /></Field></div><button type="button" disabled={busy} onClick={() => void onSave()} className={`${primaryClass} mt-4`} style={{ background: GOLD_HI }}>保存招募设置</button></div><div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4"><h2 className="font-display text-[16px] font-black" style={{ color: GOLD_HI }}>合作招募海报</h2><input aria-label="选择合作招募海报" type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => setPosterFile(event.target.files?.[0] ?? null)} className={`${inputClass} mt-3`} /><button type="button" disabled={busy || !posterFile} onClick={() => void onUpload()} className={`${primaryClass} mt-3`} style={{ background: GOLD_HI }}>上传海报</button>{posterUrl ? <img src={posterUrl} alt="合作招募海报预览" className="mt-4 max-h-[300px] w-full rounded-[14px] border border-white/10 object-contain" /> : <p className="mt-4 rounded-[14px] border border-dashed border-white/15 px-4 py-8 text-center text-[12px] text-white/40">尚未上传海报</p>}</div></section>;
}

function CreateAgentDialog({ draft, setDraft, busy, onClose, onSave }: { draft: { name: string; contact: string; goodsRatePct: number; openCardRatePct: number; rechargeRatePct: number; gptTopupRatePct: number }; setDraft: Dispatch<SetStateAction<{ name: string; contact: string; goodsRatePct: number; openCardRatePct: number; rechargeRatePct: number; gptTopupRatePct: number }>>; busy: boolean; onClose: () => void; onSave: () => Promise<void> }) {
  return <div className="fixed inset-0 z-[110] flex items-end justify-center bg-black/75 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="新增合作伙伴"><div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-[22px] border border-white/15 bg-[#121316] p-5"><div className="flex items-center justify-between"><h2 className="font-display text-[18px] font-black">新增合作伙伴</h2><button type="button" onClick={onClose} className={secondaryClass}>关闭</button></div><div className="mt-4 grid gap-3 sm:grid-cols-2"><Field label="姓名"><input aria-label="新增合作伙伴姓名" value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} className={inputClass} /></Field><Field label="联系方式"><input aria-label="新增合作伙伴联系方式" value={draft.contact} onChange={(event) => setDraft((current) => ({ ...current, contact: event.target.value }))} className={inputClass} /></Field><Field label="商品分成 %"><input aria-label="新增合作商品分成" type="number" value={draft.goodsRatePct} onChange={(event) => setDraft((current) => ({ ...current, goodsRatePct: Number(event.target.value) }))} className={inputClass} /></Field><Field label="开卡分成 %"><input aria-label="新增合作伙伴开卡分成" type="number" value={draft.openCardRatePct} onChange={(event) => setDraft((current) => ({ ...current, openCardRatePct: Number(event.target.value) }))} className={inputClass} /></Field><Field label="充值分成 %"><input aria-label="新增合作伙伴充值分成" type="number" value={draft.rechargeRatePct} onChange={(event) => setDraft((current) => ({ ...current, rechargeRatePct: Number(event.target.value) }))} className={inputClass} /></Field><Field label="GPT 代充分成 %"><input aria-label="新增合作伙伴GPT代充分成" type="number" step={0.1} value={draft.gptTopupRatePct} onChange={(event) => setDraft((current) => ({ ...current, gptTopupRatePct: Number(event.target.value) }))} className={inputClass} /></Field></div><button type="button" disabled={busy || !draft.name.trim()} onClick={() => void onSave()} className={`${primaryClass} mt-5 w-full`} style={{ background: GOLD_HI }}>{busy ? "正在创建…" : "创建合作伙伴并生成密钥"}</button></div></div>;
}
