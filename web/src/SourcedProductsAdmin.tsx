import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { isHostedShop } from "./brand";
import { VoucherPoolsAdmin } from "./VoucherPoolsAdmin";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";

// 2026-10-27 (0193): 一个选品池商品有多个规格（各自售价 / 成本 / 库存），发货方式「卡券自动发货」或「手动发货」。
type FieldType = "text" | "account" | "link" | "contact";
type SourcedField = { key: string; label: string; type: string; required: boolean; placeholder: string; secret: boolean };
type SourcedSpec = { id: number; name: string; description: string; priceYuan: number; costYuan: number | null; inventoryMode: string; stock: number | null };
type SourcedAgent = { agentId: number; agentName: string; commissionRate: number; status: string };
type SourcedProduct = {
  id: number; name: string; description: string; priceYuan: number; platformCommissionRate: number;
  deliveryMode: string; fields: SourcedField[]; specs: SourcedSpec[]; agents: SourcedAgent[];
};
type AgentChoice = { id: number; name: string; status: string };
type ManualOrder = {
  orderId: string; agentId: number | null; agentName: string; productName: string; specName: string; payableYuan: number; email: string;
  status: string; fulfillmentStatus: string; canDeliver: boolean; createdAt: number; paidAt: number | null; waitingMinutes: number; overdue: boolean;
  deliveredAt: number | null; delivery: string; fields: { key: string; label: string; type: string; value: string; secret: boolean }[];
};

type FieldDraft = { key?: string; label: string; type: FieldType; required: boolean; placeholder: string; secret: boolean };
type SpecDraft = { id?: number; name: string; description: string; priceYuan: string; costYuan: string; stock: string };
type ProductDraft = { name: string; description: string; platformCommissionRate: string; deliveryMode: "voucher" | "manual"; fields: FieldDraft[]; specs: SpecDraft[]; removeSpecIds: number[] };

const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: "text", label: "文字" },
  { value: "account", label: "账号" },
  { value: "link", label: "链接" },
  { value: "contact", label: "联系方式" },
];
const fieldTypeLabel = (t: string) => FIELD_TYPES.find((x) => x.value === t)?.label ?? t;
const deliveryLabel = (m: string) => (m === "manual" ? "手动发货" : "卡券自动发货");
const EMPTY_SPEC: SpecDraft = { name: "", description: "", priceYuan: "", costYuan: "", stock: "" };
const emptyDraft = (): ProductDraft => ({ name: "", description: "", platformCommissionRate: "10", deliveryMode: "voucher", fields: [], specs: [{ ...EMPTY_SPEC }], removeSpecIds: [] });
const draftOf = (p: SourcedProduct): ProductDraft => ({
  name: p.name, description: p.description, platformCommissionRate: String(p.platformCommissionRate),
  deliveryMode: p.deliveryMode === "manual" ? "manual" : "voucher",
  fields: p.fields.map((f) => ({ key: f.key, label: f.label, type: (FIELD_TYPES.some((x) => x.value === f.type) ? f.type : "text") as FieldType, required: f.required, placeholder: f.placeholder, secret: f.secret })),
  specs: p.specs.map((s) => ({ id: s.id, name: s.name, description: s.description, priceYuan: String(s.priceYuan), costYuan: s.costYuan == null ? "" : String(s.costYuan), stock: s.inventoryMode === "manual" && s.stock != null ? String(s.stock) : "" })),
  removeSpecIds: [],
});
const stockText = (s: SourcedSpec) => (s.inventoryMode === "pool" ? `券码 ${s.stock ?? 0} 张` : s.inventoryMode === "manual" ? `库存 ${s.stock ?? 0}` : "不限库存");
const ago = (min: number) => (min < 60 ? `${min} 分钟` : min < 1440 ? `${Math.floor(min / 60)} 小时 ${min % 60} 分钟` : `${Math.floor(min / 1440)} 天 ${Math.floor((min % 1440) / 60)} 小时`);
const when = (t: number | null) => (t ? new Date(t).toLocaleString("zh-CN", { hour12: false }) : "—");

const sourcedApi = api as unknown as typeof api & {
  adminListSourcedProducts: (args: { apiKey?: string }) => Promise<{ ok: boolean; reason: string; manualEnabled: boolean; items: (Omit<SourcedProduct, "platformCommissionRate" | "agents"> & { platformCommissionRate: string; agents: (Omit<SourcedAgent, "commissionRate"> & { commissionRate: string })[] })[] }>;
  adminSaveSourcedProduct: (args: { apiKey?: string; id?: number; name: string; description: string; deliveryMode: "voucher" | "manual"; fields: FieldDraft[]; platformCommissionRate: number; specs: { id?: number; name: string; description: string; priceYuan: number; costYuan: number | null; stock: number | null }[]; removeSpecIds: number[] }) => Promise<{ ok: boolean; reason: string; productId?: number; specIds: number[] }>;
  adminBindSourcedProduct: (args: { apiKey?: string; productId: number; agentIds: number[]; platformCommissionRate?: number }) => Promise<{ ok: boolean; reason: string; bound: number }>;
  adminUnbindSourcedProduct: (args: { apiKey?: string; productId: number; agentId: number }) => Promise<{ ok: boolean; reason: string }>;
  adminListSourcedManualOrders: (args: { apiKey?: string }) => Promise<{ ok: boolean; reason: string; pending: ManualOrder[]; delivered: ManualOrder[] }>;
  adminDeliverSourcedOrder: (args: { apiKey?: string; orderId: string; content: string; note: string }) => Promise<{ ok: boolean; reason: string }>;
  adminRevealOrderFields: (args: { apiKey?: string; orderId: string; reason: string }) => Promise<{ ok: boolean; reason: string; fields: Record<string, string>; purged: boolean }>;
  adminUpdateSetting: (args: { apiKey?: string; key: string; value: string }) => Promise<{ ok: boolean; reason: string }>;
};

function failureMessage(reason: string, fallback: string): string {
  const normalized = reason.trim();
  const known: Record<string, string> = {
    invalid_key: "登录已过期，请重新登录。",
    agent_not_found: "所选合作伙伴不存在或已被删除。",
    spec_not_found: "这个选品池商品不存在或已被删除。",
    product_not_found: "这个选品池商品不存在或已被删除。",
    invalid_rate: "平台抽成必须填写 0 到 100 之间的数字。",
    name_required: "请填写商品名称。",
  };
  if (known[normalized]) return known[normalized];
  if (normalized.includes("requires scope")) return "当前登录密钥没有管理选品池的权限。";
  // 后端原因写成「代码: 中文说明」时，直接显示中文说明
  const colon = normalized.indexOf(": ");
  if (colon > 0 && /[一-龥]/.test(normalized.slice(colon))) return normalized.slice(colon + 2);
  return normalized ? `${fallback}，后端返回：${normalized}` : `${fallback}，后端没有返回具体原因。`;
}

const inputCls = "mt-1.5 w-full rounded-[14px] border border-white/15 bg-black/40 px-4 py-3 text-sm text-white placeholder:text-white/30";
const smallInputCls = "w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white placeholder:text-white/30";

// 新建 / 编辑：商品信息、发货方式、顾客要填的资料（手动发货）、全部规格，一次保存。
function ProductEditor({ initial, productId, manualEnabled, onSaved, onCancel }: { initial: ProductDraft; productId?: number; manualEnabled: boolean; onSaved: (msg: string, productId?: number) => void; onCancel?: () => void }) {
  const [d, setD] = useState<ProductDraft>(initial);
  const [err, setErr] = useState("");
  const manualLocked = !manualEnabled && initial.deliveryMode !== "manual";
  const set = (patch: Partial<ProductDraft>) => setD((cur) => ({ ...cur, ...patch }));
  const setSpec = (i: number, patch: Partial<SpecDraft>) => setD((cur) => ({ ...cur, specs: cur.specs.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const setField = (i: number, patch: Partial<FieldDraft>) => setD((cur) => ({ ...cur, fields: cur.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) }));
  const removeSpec = (i: number) => setD((cur) => {
    const s = cur.specs[i];
    return { ...cur, specs: cur.specs.filter((_, j) => j !== i), removeSpecIds: s?.id != null ? [...cur.removeSpecIds, s.id] : cur.removeSpecIds };
  });
  const saveMut = useMutation({
    mutationFn: async () => {
      const name = d.name.trim();
      if (!name) throw new Error("请填写商品名称。");
      const rate = Number(d.platformCommissionRate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error("平台抽成必须填写 0 到 100 之间的数字。");
      if (d.specs.length === 0) throw new Error("至少要有一个规格。");
      const specs = d.specs.map((s, i) => {
        const label = s.name.trim() || `第 ${i + 1} 个规格`;
        if (!s.name.trim()) throw new Error(`${label}：请填写规格名称。`);
        const price = Number(s.priceYuan);
        if (!Number.isInteger(price) || price <= 0) throw new Error(`${label}：售价必须是大于 0 的整数。`);
        const cost = s.costYuan.trim() === "" ? null : Number(s.costYuan);
        if (cost != null && (!Number.isFinite(cost) || cost < 0)) throw new Error(`${label}：成本要填不小于 0 的数字，或留空。`);
        const stock = d.deliveryMode === "manual" && s.stock.trim() !== "" ? Number(s.stock) : null;
        if (stock != null && (!Number.isInteger(stock) || stock < 0)) throw new Error(`${label}：库存要填整数，留空表示不限。`);
        return { ...(s.id != null ? { id: s.id } : {}), name: s.name.trim(), description: s.description.trim(), priceYuan: price, costYuan: cost, stock };
      });
      if (d.deliveryMode === "manual") for (const f of d.fields) if (!f.label.trim()) throw new Error("每项资料都要填名称。");
      return sourcedApi.adminSaveSourcedProduct({ ...(productId != null ? { id: productId } : {}), name, description: d.description.trim(), deliveryMode: d.deliveryMode, fields: d.deliveryMode === "manual" ? d.fields.map((f) => ({ ...f, label: f.label.trim(), placeholder: f.placeholder.trim() })) : [], platformCommissionRate: rate, specs, removeSpecIds: d.removeSpecIds });
    },
    onSuccess: (r) => {
      if (!r.ok) { setErr(failureMessage(r.reason, "保存失败")); return; }
      setErr("");
      onSaved(productId != null ? "已保存。" : `选品池商品已创建（#${r.productId}）。`, r.productId);
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "保存失败，请稍后再试。"),
  });

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
        <label className="block"><span className="text-[12px] font-bold text-white/60">商品名称 *</span><input aria-label="选品池商品名称" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="例如 音乐会员代开" className={inputCls} /></label>
        <label className="block"><span className="text-[12px] font-bold text-white/60">平台抽成 %</span><input aria-label="选品池商品平台抽成" type="number" min="0" max="100" step="0.1" value={d.platformCommissionRate} onChange={(e) => set({ platformCommissionRate: e.target.value })} className={inputCls} /></label>
      </div>
      <label className="block"><span className="text-[12px] font-bold text-white/60">商品描述</span><textarea aria-label="选品池商品描述" rows={3} value={d.description} onChange={(e) => set({ description: e.target.value })} className={`${inputCls} resize-y leading-relaxed`} /></label>

      <fieldset>
        <legend className="text-[12px] font-bold text-white/60">发货方式</legend>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          {([["voucher", "卡券自动发货", "付款后自动发券池里的卡密"], ["manual", "手动发货", "顾客填资料，付款后合作伙伴手动办理"]] as const).map(([value, label, hint]) => {
            const disabled = value === "manual" && manualLocked;
            const on = d.deliveryMode === value;
            return (
              <button key={value} type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => set({ deliveryMode: value })} className={`rounded-[14px] border p-3 text-left disabled:cursor-not-allowed disabled:opacity-40 ${on ? "border-[#c9a227] bg-[#c9a227]/15" : "border-white/15 bg-black/25"}`}>
                <span className="block text-[13px] font-black" style={on ? { color: GOLD_HI } : undefined}>{label}</span>
                <span className="mt-0.5 block text-[11px] text-white/50">{hint}</span>
              </button>
            );
          })}
        </div>
        {manualLocked ? <p className="mt-2 text-[11.5px] text-white/45">手动发货还没打开。在本页上方打开「手动发货」开关后才能选。</p> : null}
        {productId != null && initial.deliveryMode !== d.deliveryMode ? <p className="mt-2 rounded-[12px] border border-amber-300/30 bg-amber-400/10 p-2.5 text-[11.5px] text-amber-100">换了发货方式：已付款还没交付的订单按下单时的方式处理；保存后新订单按新方式。</p> : null}
      </fieldset>

      {d.deliveryMode === "manual" ? (
        <section className="rounded-[16px] border border-white/10 bg-black/20 p-3">
          <div className="flex items-center justify-between gap-2"><h3 className="text-[13px] font-black">顾客下单要填的资料</h3><button type="button" disabled={d.fields.length >= 10} onClick={() => set({ fields: [...d.fields, { label: "", type: "account", required: true, placeholder: "", secret: false }] })} className="rounded-full border px-3 py-1.5 text-[11.5px] font-black disabled:opacity-40" style={{ borderColor: GOLD, color: GOLD_HI }}>+ 加一项</button></div>
          <p className="mt-1 text-[11px] text-white/45">例如音乐会员要顾客的账号。勾「加密」的资料（如密码）加密保存，合作伙伴点「查看」才显示，交付后自动删除。</p>
          {d.fields.length === 0 ? <p className="mt-3 text-[12px] text-white/40">还没有资料项，顾客下单不用填资料。</p> : null}
          <div className="mt-3 space-y-2">
            {d.fields.map((f, i) => (
              <div key={i} className="rounded-[12px] border border-white/[0.08] bg-black/25 p-2.5">
                <div className="grid grid-cols-[1fr_110px] gap-2">
                  <input aria-label={`资料 ${i + 1} 名称`} value={f.label} onChange={(e) => setField(i, { label: e.target.value })} placeholder="资料名称，如 音乐账号" className={smallInputCls} />
                  <select aria-label={`资料 ${i + 1} 类型`} value={f.type} onChange={(e) => setField(i, { type: e.target.value as FieldType })} className={`${smallInputCls} bg-[#17171b]`}>{FIELD_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
                </div>
                <input aria-label={`资料 ${i + 1} 提示`} value={f.placeholder} onChange={(e) => setField(i, { placeholder: e.target.value })} placeholder="输入框里的提示（选填），如 手机号或邮箱" className={`${smallInputCls} mt-2`} />
                <div className="mt-2 flex flex-wrap items-center gap-4 text-[12px] text-white/70">
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} className="h-4 w-4 accent-[#c9a227]" />必填</label>
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.secret} onChange={(e) => setField(i, { secret: e.target.checked })} className="h-4 w-4 accent-[#c9a227]" />加密</label>
                  <span className="flex-1" />
                  <button type="button" disabled={i === 0} onClick={() => set({ fields: d.fields.map((x, j) => (j === i - 1 ? f : j === i ? d.fields[i - 1]! : x)) })} className="text-[11.5px] font-bold text-white/50 disabled:opacity-30">上移</button>
                  <button type="button" onClick={() => set({ fields: d.fields.filter((_, j) => j !== i) })} className="text-[11.5px] font-bold text-red-200">删除</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="rounded-[16px] border border-white/10 bg-black/20 p-3">
        <div className="flex items-center justify-between gap-2"><h3 className="text-[13px] font-black">规格（面额）</h3><button type="button" disabled={d.specs.length >= 30} onClick={() => set({ specs: [...d.specs, { ...EMPTY_SPEC }] })} className="rounded-full border px-3 py-1.5 text-[11.5px] font-black disabled:opacity-40" style={{ borderColor: GOLD, color: GOLD_HI }}>+ 加规格</button></div>
        <p className="mt-1 text-[11px] text-white/45">{d.deliveryMode === "manual" ? "每个规格各自的售价、成本、库存。库存留空 = 不限，交付一单减一。" : "每个规格各自的售价、成本；库存就是它券池里的卡密数量（在「券池」里导入）。"}新加的规格自动绑给这个商品已绑定的合作伙伴。</p>
        <div className="mt-3 space-y-2">
          {d.specs.map((s, i) => (
            <div key={s.id ?? `new-${i}`} className="rounded-[12px] border border-white/[0.08] bg-black/25 p-2.5">
              <div className="flex items-center gap-2"><span className="text-[11px] font-black text-white/40">{s.id != null ? `#${s.id}` : "新"}</span><input aria-label={`规格 ${i + 1} 名称`} value={s.name} onChange={(e) => setSpec(i, { name: e.target.value })} placeholder="规格名称，如 一个月" className={smallInputCls} /><button type="button" disabled={d.specs.length <= 1} onClick={() => removeSpec(i)} className="flex-none text-[11.5px] font-bold text-red-200 disabled:opacity-30">删除</button></div>
              <div className={`mt-2 grid gap-2 ${d.deliveryMode === "manual" ? "grid-cols-3" : "grid-cols-2"}`}>
                <label className="block text-[11px] text-white/50">售价（元）*<input aria-label={`规格 ${i + 1} 售价`} type="number" min="1" step="1" inputMode="numeric" value={s.priceYuan} onChange={(e) => setSpec(i, { priceYuan: e.target.value })} className={`${smallInputCls} mt-1`} /></label>
                <label className="block text-[11px] text-white/50">成本（元）<input aria-label={`规格 ${i + 1} 成本`} type="number" min="0" step="0.01" value={s.costYuan} onChange={(e) => setSpec(i, { costYuan: e.target.value })} placeholder="选填" className={`${smallInputCls} mt-1`} /></label>
                {d.deliveryMode === "manual" ? <label className="block text-[11px] text-white/50">库存<input aria-label={`规格 ${i + 1} 库存`} type="number" min="0" step="1" value={s.stock} onChange={(e) => setSpec(i, { stock: e.target.value })} placeholder="不限" className={`${smallInputCls} mt-1`} /></label> : null}
              </div>
              <input aria-label={`规格 ${i + 1} 说明`} value={s.description} onChange={(e) => setSpec(i, { description: e.target.value })} placeholder="规格说明（选填）" className={`${smallInputCls} mt-2`} />
            </div>
          ))}
        </div>
        {d.removeSpecIds.length > 0 ? <p className="mt-2 text-[11.5px] text-amber-100/80">保存后下架 {d.removeSpecIds.length} 个规格（不再绑定、不再卖；已有订单不受影响）。</p> : null}
      </section>

      {err ? <p role="alert" className="rounded-[12px] border border-red-400/30 bg-red-500/10 p-3 text-[12.5px] font-bold text-red-100">{err}</p> : null}
      <div className="flex gap-2">
        {onCancel ? <button type="button" disabled={saveMut.isPending} onClick={onCancel} className="flex-1 rounded-full border border-white/20 py-3 text-[13px] font-black text-white/70 disabled:opacity-40">取消</button> : null}
        <button type="button" disabled={saveMut.isPending} onClick={() => saveMut.mutate()} className="flex-1 rounded-full py-3 text-[13px] font-black text-black disabled:opacity-40" style={{ background: GOLD }}>{saveMut.isPending ? "保存中…" : "保存"}</button>
      </div>
    </div>
  );
}

// 店主的「待手动发货」：所有合作伙伴卖出的手动发货订单，店主也能交付。
function ManualOrdersPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-sourced-manual-orders"], queryFn: () => sourcedApi.adminListSourcedManualOrders({}), retry: false, refetchInterval: 60_000 });
  const [drafts, setDrafts] = useState<Record<string, { content: string; note: string }>>({});
  const [revealed, setRevealed] = useState<Record<string, Record<string, string>>>({});
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const pending = q.data?.pending ?? [];
  const delivered = q.data?.delivered ?? [];

  const reveal = async (orderId: string) => {
    const r = await sourcedApi.adminRevealOrderFields({ orderId, reason: "选品池手动发货：查看顾客资料" });
    if (r.ok) setRevealed((cur) => ({ ...cur, [orderId]: r.fields }));
    else setMsg((cur) => ({ ...cur, [orderId]: failureMessage(r.reason, "查看失败") }));
  };
  const deliver = async (o: ManualOrder) => {
    const dr = drafts[o.orderId] ?? { content: "", note: "" };
    if (!dr.content.trim() && !dr.note.trim()) { setMsg((cur) => ({ ...cur, [o.orderId]: "请填写交付内容或备注。" })); return; }
    if (!await confirmBox(`确定这单已经办好了吗？点确定后订单变成「已交付」，并把交付内容发邮件给顾客。\n\n${o.productName} · ${o.specName}（${o.orderId}）`)) return;
    setBusy(o.orderId);
    try {
      const r = await sourcedApi.adminDeliverSourcedOrder({ orderId: o.orderId, content: dr.content, note: dr.note });
      if (!r.ok) { setMsg((cur) => ({ ...cur, [o.orderId]: failureMessage(r.reason, "交付失败") })); return; }
      setDrafts((cur) => { const n = { ...cur }; delete n[o.orderId]; return n; });
      await qc.invalidateQueries({ queryKey: ["admin-sourced-manual-orders"] });
    } finally { setBusy(""); }
  };

  if (q.isPending) return <p className="mt-5 text-[13px] font-semibold text-white/55">正在加载待手动发货订单…</p>;
  if (q.isError || (q.data && !q.data.ok)) return <p role="alert" className="mt-5 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12.5px] font-bold text-red-100">{q.data ? failureMessage(q.data.reason, "加载失败") : "加载失败，请稍后重试。"}</p>;
  return (
    <div className="mt-4 space-y-3">
      <p className="text-[12px] leading-relaxed text-white/50">选品池「手动发货」商品付款后在这里等交付。卖出这单的合作伙伴在合作后台也能看到并交付；店主可以替合作伙伴交付。超过 24 小时没交付的标红。</p>
      {pending.length === 0 ? <div className="rounded-[18px] border border-dashed border-white/15 bg-white/[0.03] px-5 py-8 text-center text-[13px] font-bold text-white/60">现在没有待手动发货的订单。</div> : null}
      {pending.map((o) => {
        const dr = drafts[o.orderId] ?? { content: "", note: "" };
        const rv = revealed[o.orderId];
        return (
          <article key={o.orderId} className={`rounded-[18px] border p-4 ${o.overdue ? "border-red-400/50 bg-red-500/[0.07]" : "border-white/10 bg-white/[0.04]"}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0"><h3 className="text-[14.5px] font-black">{o.productName} · {o.specName}</h3><p className="mt-0.5 break-all text-[11.5px] text-white/50">{o.orderId} · {o.email} · 合作伙伴 {o.agentName || "—"}</p></div>
              <div className="text-right"><p className="text-[15px] font-black" style={{ color: GOLD_HI }}>¥{o.payableYuan}</p>{o.overdue ? <span className="mt-1 inline-block rounded-full bg-red-500/30 px-2 py-0.5 text-[10.5px] font-black text-red-100">超过 24 小时未交付</span> : null}</div>
            </div>
            <p className="mt-2 text-[11.5px] text-white/50">付款 {when(o.paidAt)} · 已等 {ago(o.waitingMinutes)}{o.canDeliver ? "" : ` · ${o.fulfillmentStatus}（暂不能交付）`}</p>
            {o.fields.length > 0 ? (
              <dl className="mt-3 grid gap-2 rounded-[12px] border border-white/[0.08] bg-black/25 p-3 sm:grid-cols-2">
                {o.fields.map((f) => <div key={f.key}><dt className="text-[11px] text-white/45">{f.label} <span className="text-white/30">· {fieldTypeLabel(f.type)}</span></dt><dd className="mt-0.5 select-all break-all text-[13px] font-bold">{f.secret ? (rv ? (rv[f.key] ?? "") : <span className="text-white/50">已加密 <button type="button" onClick={() => void reveal(o.orderId)} className="ml-1 underline" style={{ color: GOLD_HI }}>查看</button></span>) : (f.value || "—")}</dd></div>)}
              </dl>
            ) : <p className="mt-3 text-[12px] text-white/40">顾客没有填资料。</p>}
            {o.canDeliver ? (
              <div className="mt-3 space-y-2">
                <textarea aria-label={`订单 ${o.orderId} 交付内容`} rows={3} value={dr.content} onChange={(e) => setDrafts((cur) => ({ ...cur, [o.orderId]: { ...dr, content: e.target.value } }))} placeholder="交付内容：发给顾客的账号、卡密、办理结果等" className={`${smallInputCls} resize-y leading-relaxed`} />
                <input aria-label={`订单 ${o.orderId} 备注`} value={dr.note} onChange={(e) => setDrafts((cur) => ({ ...cur, [o.orderId]: { ...dr, note: e.target.value } }))} placeholder="备注（选填），如 到期日" className={smallInputCls} />
                <button type="button" disabled={busy === o.orderId} onClick={() => void deliver(o)} className="w-full rounded-full py-2.5 text-[13px] font-black text-black disabled:opacity-40" style={{ background: GOLD }}>{busy === o.orderId ? "提交中…" : "已交付"}</button>
              </div>
            ) : null}
            {msg[o.orderId] ? <p role="alert" className="mt-2 text-[12px] font-bold text-red-200">{msg[o.orderId]}</p> : null}
          </article>
        );
      })}
      {delivered.length > 0 ? (
        <details className="rounded-[18px] border border-white/10 bg-white/[0.03] p-4">
          <summary className="cursor-pointer text-[13px] font-black text-white/75">最近已交付（{delivered.length}）</summary>
          <div className="mt-3 space-y-2">{delivered.map((o) => <div key={o.orderId} className="rounded-[12px] border border-white/[0.08] bg-black/25 p-3 text-[12px]"><p className="font-bold">{o.productName} · {o.specName} · ¥{o.payableYuan}</p><p className="mt-0.5 text-white/45">{o.orderId} · 合作伙伴 {o.agentName || "—"} · 交付于 {when(o.deliveredAt)}</p><p className="mt-1.5 whitespace-pre-wrap break-all text-white/75">{o.delivery}</p></div>)}</div>
        </details>
      ) : null}
    </div>
  );
}

export function SourcedProductsAdmin() {
  const qc = useQueryClient();
  const [view, setView] = useState<"products" | "manual">("products");
  const [mode, setMode] = useState<"create" | "bind" | "unbind" | null>(null);
  const [activeProduct, setActiveProduct] = useState<SourcedProduct | null>(null);
  const [unbindAgent, setUnbindAgent] = useState<SourcedAgent | null>(null);
  const [selectedAgentIds, setSelectedAgentIds] = useState<number[]>([]);
  const [bindRate, setBindRate] = useState("");
  const [agentSearch, setAgentSearch] = useState("");
  const [message, setMessage] = useState("");
  const [editingProductId, setEditingProductId] = useState<number | null>(null);
  const [productTab, setProductTab] = useState<"details" | "agents" | "vouchers">("details");
  const [voucherSpecId, setVoucherSpecId] = useState<number | null>(null);
  const [editorKey, setEditorKey] = useState(0);

  const productsQ = useQuery({
    queryKey: ["admin-sourced-products"],
    // The backend sends rates as strings; this page works with numbers.
    queryFn: async () => {
      const r = await sourcedApi.adminListSourcedProducts({});
      const items: SourcedProduct[] = (r.items ?? []).map((p) => ({
        ...p,
        platformCommissionRate: Number(p.platformCommissionRate) || 0,
        agents: p.agents.map((a) => ({ ...a, commissionRate: Number(a.commissionRate) || 0 })),
      }));
      return { ...r, items };
    },
    retry: false,
  });
  const agentsQ = useQuery({
    queryKey: ["admin-agents"],
    queryFn: () => api.adminListAgents({}),
    retry: false,
  });
  const manualQ = useQuery({ queryKey: ["admin-sourced-manual-orders"], queryFn: () => sourcedApi.adminListSourcedManualOrders({}), retry: false, refetchInterval: 60_000 });
  const manualEnabled = productsQ.data?.manualEnabled ?? false;
  const pendingCount = manualQ.data?.pending.length ?? 0;
  const overdueCount = manualQ.data?.pending.filter((o) => o.overdue).length ?? 0;

  const agents = (agentsQ.data?.agents ?? []) as AgentChoice[];
  const shownAgents = useMemo(() => {
    const term = agentSearch.trim().toLocaleLowerCase();
    if (!term) return agents;
    return agents.filter((agent) => agent.name.toLocaleLowerCase().includes(term) || String(agent.id).includes(term));
  }, [agentSearch, agents]);

  const closeModal = () => {
    setMode(null);
    setActiveProduct(null);
    setUnbindAgent(null);
    setSelectedAgentIds([]);
    setBindRate("");
    setAgentSearch("");
  };

  const switchMut = useMutation({
    mutationFn: async () => {
      const next = manualEnabled ? "0" : "1";
      const text = next === "1"
        ? "打开「手动发货」？打开后可以建手动发货商品；顾客填资料下单，付款后由合作伙伴手动交付。"
        : "关闭「手动发货」？关闭后手动发货商品从合作伙伴店里下架、不能再下单；已付款的订单仍然可以交付。";
      if (!await confirmBox(text)) return null;
      return sourcedApi.adminUpdateSetting({ key: "sourced_manual_delivery_enabled", value: next });
    },
    onSuccess: async (r) => {
      if (!r) return;
      if (!r.ok) { setMessage(failureMessage(r.reason, "切换失败")); return; }
      setMessage(manualEnabled ? "手动发货已关闭。" : "手动发货已打开。");
      await qc.invalidateQueries({ queryKey: ["admin-sourced-products"] });
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "切换失败，请稍后再试。"),
  });

  const bindMut = useMutation({
    mutationFn: async () => {
      if (!activeProduct) throw new Error("没有选择商品，请重新打开绑定窗口。");
      if (selectedAgentIds.length === 0) throw new Error("请至少选择一位合作伙伴。");
      const raw = bindRate.trim();
      const parsed = raw === "" ? undefined : Number(raw);
      if (parsed != null && (!Number.isFinite(parsed) || parsed < 0 || parsed > 100)) throw new Error("平台抽成必须填写 0 到 100 之间的数字，留空则使用商品默认值。");
      return sourcedApi.adminBindSourcedProduct({ productId: activeProduct.id, agentIds: selectedAgentIds, ...(parsed == null ? {} : { platformCommissionRate: parsed }) });
    },
    onSuccess: async (result) => {
      if (!result.ok) { setMessage(failureMessage(result.reason, "绑定失败")); return; }
      setMessage(`已为 ${result.bound} 位合作伙伴绑定选品池商品（全部规格）。`);
      closeModal();
      await qc.invalidateQueries({ queryKey: ["admin-sourced-products"] });
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "绑定失败，请稍后再试。"),
  });

  const unbindMut = useMutation({
    mutationFn: async () => {
      if (!activeProduct || !unbindAgent) throw new Error("解绑信息已过期，请重新操作。");
      return sourcedApi.adminUnbindSourcedProduct({ productId: activeProduct.id, agentId: unbindAgent.agentId });
    },
    onSuccess: async (result) => {
      if (!result.ok) { setMessage(failureMessage(result.reason, "解绑失败")); return; }
      setMessage("已解绑该合作伙伴。");
      closeModal();
      await qc.invalidateQueries({ queryKey: ["admin-sourced-products"] });
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : "解绑失败，请稍后再试。"),
  });

  const products = productsQ.data?.items ?? [];
  const listError = productsQ.isError
    ? "选品池加载失败，请稍后重试。"
    : productsQ.data && !productsQ.data.ok
      ? failureMessage(productsQ.data.reason, "选品池加载失败")
      : "";
  const editingProduct = editingProductId == null ? null : products.find((product) => product.id === editingProductId) ?? null;
  const openBind = (product: SourcedProduct) => { setMessage(""); setActiveProduct(product); setSelectedAgentIds([]); setBindRate(""); setMode("bind"); };
  const afterSave = async (msg: string, productId?: number) => {
    setMessage(msg);
    await qc.invalidateQueries({ queryKey: ["admin-sourced-products"] });
    if (mode === "create") { closeModal(); if (productId != null) { setEditingProductId(productId); setProductTab("details"); } }
    setEditorKey((k) => k + 1);
  };

  const modal = mode ? <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-3 backdrop-blur-sm sm:items-center" onMouseDown={(event) => { if (event.currentTarget === event.target && !bindMut.isPending && !unbindMut.isPending && mode !== "create") closeModal(); }}><section role="dialog" aria-modal="true" aria-label={mode === "create" ? "新建选品池商品" : mode === "bind" ? "绑定合作伙伴" : "确认解绑合作伙伴"} className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-[22px] border border-white/15 bg-[#151518] p-5 shadow-2xl">
    {mode === "create" ? <>
      <h2 className="font-display text-[19px] font-black">新建选品池商品</h2>
      <p className="mt-1 mb-4 text-[12px] text-white/50">一个商品可以有多个规格（面额），每个规格单独定价。合作伙伴店里显示成一个商品，顾客选规格下单。</p>
      <ProductEditor initial={emptyDraft()} manualEnabled={manualEnabled} onSaved={(m, id) => void afterSave(m, id)} onCancel={closeModal} />
    </> : null}
    {mode === "bind" && activeProduct ? <>
      <h2 className="font-display text-[19px] font-black">绑定合作伙伴</h2><p className="mt-1 text-[12.5px] text-white/50">{activeProduct.name} · {activeProduct.specs.length} 个规格全部绑定 · 默认平台抽成 {activeProduct.platformCommissionRate}%</p>
      <label className="mt-4 block"><span className="sr-only">搜索合作伙伴</span><input aria-label="搜索要绑定的合作伙伴" type="search" value={agentSearch} onChange={(event) => setAgentSearch(event.target.value)} placeholder="搜索合作伙伴名或编号" className="w-full rounded-[14px] border border-white/15 bg-black/40 px-4 py-3 text-sm text-white placeholder:text-white/30" /></label>
      <div className="mt-3 max-h-[300px] space-y-2 overflow-y-auto rounded-[14px] border border-white/10 bg-black/20 p-2">{shownAgents.map((agent) => <label key={agent.id} className="flex cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2.5 hover:bg-white/[0.05]"><input aria-label={`选择合作伙伴 ${agent.name}`} type="checkbox" checked={selectedAgentIds.includes(agent.id)} onChange={(event) => setSelectedAgentIds((current) => event.target.checked ? [...new Set([...current, agent.id])] : current.filter((id) => id !== agent.id))} className="h-4 w-4 accent-[#c9a227]" /><span className="min-w-0 flex-1 truncate text-[12.5px] font-bold">{agent.name}</span><span className="text-[11px] text-white/40">#{agent.id} · {agent.status}</span></label>)}{shownAgents.length === 0 ? <p className="px-3 py-5 text-center text-[12px] text-white/40">没有找到合作伙伴。</p> : null}</div>
      <label className="mt-4 block"><span className="text-[12px] font-bold text-white/60">平台抽成 %（留空用商品默认值）</span><input aria-label="绑定合作伙伴平台抽成" type="number" min="0" max="100" step="0.1" value={bindRate} onChange={(event) => setBindRate(event.target.value)} placeholder={`默认 ${activeProduct.platformCommissionRate}`} className="mt-1.5 w-full rounded-[14px] border border-white/15 bg-black/40 px-4 py-3 text-sm text-white placeholder:text-white/30" /></label>
      <p className="mt-3 text-[11.5px] font-bold text-white/45">已选 {selectedAgentIds.length} 位合作伙伴</p>
      <div className="mt-5 flex gap-2"><button type="button" disabled={bindMut.isPending} onClick={closeModal} className="flex-1 rounded-full border border-white/20 py-3 text-[13px] font-black text-white/70 disabled:opacity-40">取消</button><button type="button" disabled={bindMut.isPending} onClick={() => bindMut.mutate()} className="flex-1 rounded-full py-3 text-[13px] font-black text-black disabled:opacity-40" style={{ background: GOLD }}>{bindMut.isPending ? "绑定中…" : "保存绑定"}</button></div>
    </> : null}
    {mode === "unbind" && activeProduct && unbindAgent ? <>
      <h2 className="font-display text-[19px] font-black">确认解绑合作伙伴</h2><p className="mt-3 text-[13px] leading-relaxed text-white/65">确定把 <strong className="text-white">{unbindAgent.agentName}</strong> 从「{activeProduct.name}」解绑吗？解绑后，这个商品的全部规格都不再显示在该合作伙伴店里。</p>
      <div className="mt-5 flex gap-2"><button type="button" disabled={unbindMut.isPending} onClick={closeModal} className="flex-1 rounded-full border border-white/20 py-3 text-[13px] font-black text-white/70 disabled:opacity-40">取消</button><button type="button" disabled={unbindMut.isPending} onClick={() => unbindMut.mutate()} className="flex-1 rounded-full border border-red-400/40 bg-red-500/15 py-3 text-[13px] font-black text-red-100 disabled:opacity-40">{unbindMut.isPending ? "解绑中…" : "确认解绑"}</button></div>
    </> : null}
  </section></div> : null;

  const agentRows = (product: SourcedProduct) => product.agents.length === 0 ? <p className="mt-2 text-[12px] text-white/40">暂未绑定合作伙伴。</p> : <div className="mt-2 space-y-2">{product.agents.map((agent) => <div key={agent.agentId} className="flex flex-wrap items-center gap-2 rounded-[12px] border border-white/[0.08] bg-black/25 p-3"><span className="min-w-0 flex-1 text-[12.5px] font-bold">{agent.agentName}</span><span className="text-[11.5px] font-black" style={{ color: GOLD_HI }}>平台抽成 {agent.commissionRate}%</span><span className="rounded-full bg-white/10 px-2 py-0.5 text-[10.5px] text-white/55">{agent.status}</span><button type="button" onClick={() => { setActiveProduct(product); setUnbindAgent(agent); setMode("unbind"); }} className="rounded-full border border-red-400/40 px-3 py-1.5 text-[11px] font-black text-red-200">解绑</button></div>)}</div>;

  if (editingProduct) {
    const voucherSpec = editingProduct.specs.find((s) => s.id === voucherSpecId) ?? editingProduct.specs[0];
    return (
      <div>
        <button type="button" onClick={() => { setEditingProductId(null); setProductTab("details"); setMessage(""); }} className="text-[12.5px] font-bold text-white/60 underline">返回选品池</button>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
          <div><div className="flex flex-wrap items-center gap-2"><h1 className="font-display text-[24px] font-black">{editingProduct.name}</h1><span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-black text-white/60">选品池</span><span className="rounded-full bg-[#c9a227]/20 px-2.5 py-1 text-[11px] font-black" style={{ color: GOLD_HI }}>{deliveryLabel(editingProduct.deliveryMode)}</span></div><p className="mt-1 text-[12.5px] text-white/50">{editingProduct.specs.length} 个规格 · ¥{editingProduct.priceYuan} 起 · 平台抽成 {editingProduct.platformCommissionRate}%</p></div>
        </div>
        {message ? <p role="status" className="mt-4 rounded-[14px] border border-white/15 bg-white/[0.05] p-3 text-[12.5px] font-semibold text-white/85">{message}</p> : null}
        <div className={`mt-5 grid ${editingProduct.deliveryMode === "manual" ? "grid-cols-2" : "grid-cols-3"} gap-2 rounded-[16px] border border-white/10 bg-white/[0.03] p-1.5`} role="tablist" aria-label="选品池商品设置">
          {([["details", "商品与规格"], ["agents", "合作伙伴绑定"], ...(editingProduct.deliveryMode === "manual" ? [] : [["vouchers", "券池"]])] as [typeof productTab, string][]).map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={productTab === value} onClick={() => { setProductTab(value); setMessage(""); }} className={`rounded-[12px] px-2 py-2.5 text-[12px] font-black ${productTab === value ? "bg-[#c9a227] text-black" : "text-white/60"}`}>{label}</button>)}
        </div>

        {productTab === "details" ? <section className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5"><ProductEditor key={`${editingProduct.id}-${editorKey}`} initial={draftOf(editingProduct)} productId={editingProduct.id} manualEnabled={manualEnabled} onSaved={(m) => void afterSave(m)} /></section> : null}

        {productTab === "agents" ? <section className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-display text-[17px] font-black">合作伙伴绑定</h2><p className="mt-1 text-[11.5px] text-white/45">只让指定合作伙伴看到并销售这个商品（全部规格）。</p></div><button type="button" onClick={() => openBind(editingProduct)} className="rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>绑定合作伙伴</button></div>{agentRows(editingProduct)}</section> : null}

        {productTab === "vouchers" && voucherSpec ? <div className="mt-4">
          {editingProduct.specs.length > 1 ? <div className="mb-3 flex flex-wrap gap-2" role="radiogroup" aria-label="选择规格的券池">{editingProduct.specs.map((s) => <button key={s.id} type="button" role="radio" aria-checked={s.id === voucherSpec.id} onClick={() => setVoucherSpecId(s.id)} className={`rounded-full border px-3.5 py-1.5 text-[12px] font-black ${s.id === voucherSpec.id ? "border-[#c9a227] bg-[#c9a227] text-black" : "border-white/20 text-white/70"}`}>{s.name} · {stockText(s)}</button>)}</div> : null}
          <VoucherPoolsAdmin key={voucherSpec.id} initialSpecId={voucherSpec.id} initialSpecName={`${editingProduct.name} ${voucherSpec.name}`} onBack={() => setProductTab("details")} />
        </div> : null}
        {modal}
      </div>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[26px] font-black">选品池</h1>
          <p className="mt-1 text-[12.5px] leading-relaxed text-white/50">在这里创建独立商品（可以有多个规格），再绑定给指定合作伙伴。{isHostedShop() ? "选品池商品不在你的店铺里卖，成交后合作伙伴按设置的比例给你抽成。" : "选品池商品不上主站，成交后由合作伙伴按设置比例给平台抽成。"}</p>
        </div>
        <button type="button" onClick={() => { setMessage(""); setMode("create"); }} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新建选品池商品</button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3 rounded-[16px] border border-white/10 bg-white/[0.03] p-3">
        <div className="min-w-0 flex-1"><p className="text-[13px] font-black">手动发货：<span style={{ color: manualEnabled ? "#86efac" : undefined }} className={manualEnabled ? "" : "text-white/50"}>{manualEnabled ? "已打开" : "已关闭"}</span></p><p className="mt-0.5 text-[11.5px] text-white/45">关着时不能建手动发货商品，已有的手动发货商品不在合作伙伴店里卖。</p></div>
        <button type="button" disabled={switchMut.isPending || productsQ.isPending} onClick={() => switchMut.mutate()} className="rounded-full border border-white/25 px-4 py-2 text-[12px] font-black text-white/80 disabled:opacity-40">{manualEnabled ? "关闭" : "打开"}</button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 rounded-[16px] border border-white/10 bg-white/[0.03] p-1.5" role="tablist" aria-label="选品池">
        <button type="button" role="tab" aria-selected={view === "products"} onClick={() => setView("products")} className={`rounded-[12px] px-2 py-2.5 text-[12.5px] font-black ${view === "products" ? "bg-[#c9a227] text-black" : "text-white/60"}`}>商品（{products.length}）</button>
        <button type="button" role="tab" aria-selected={view === "manual"} onClick={() => setView("manual")} className={`rounded-[12px] px-2 py-2.5 text-[12.5px] font-black ${view === "manual" ? "bg-[#c9a227] text-black" : "text-white/60"}`}>待手动发货（{pendingCount}）{overdueCount > 0 ? <span className="ml-1 rounded-full bg-red-500 px-1.5 text-[10.5px] text-white">{overdueCount} 超时</span> : null}</button>
      </div>

      {message ? <p role="status" className="mt-4 rounded-[14px] border border-white/15 bg-white/[0.05] p-3 text-[12.5px] font-semibold text-white/85">{message}</p> : null}

      {view === "manual" ? <ManualOrdersPanel /> : <>
        {listError ? <div className="mt-4 rounded-[18px] border border-red-400/30 bg-red-500/10 p-4"><p role="alert" className="text-[12.5px] font-bold text-red-100">{listError}</p><button type="button" onClick={() => void productsQ.refetch()} className="mt-3 rounded-full border border-red-200/40 px-4 py-2 text-[12px] font-black text-red-100">重新加载</button></div> : null}
        {productsQ.isPending ? <p className="mt-5 text-[13px] font-semibold text-white/55">正在加载选品池…</p> : null}
        {!productsQ.isPending && !listError && products.length === 0 ? <div className="mt-5 rounded-[20px] border border-dashed border-white/15 bg-white/[0.03] px-5 py-10 text-center"><p className="text-[14px] font-black text-white/80">选品池还没有商品</p><p className="mt-1 text-[12px] text-white/45">点右上角按钮创建第一个商品。</p></div> : null}

        <div className="mt-5 space-y-3">
          {products.map((product) => (
            <article key={product.id} className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><h2 className="font-display text-[16px] font-black">{product.name}</h2><span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-black text-white/70">#{product.id}</span><span className="rounded-full bg-[#c9a227]/20 px-2.5 py-1 text-[11px] font-black" style={{ color: GOLD_HI }}>{deliveryLabel(product.deliveryMode)}</span></div>
                  {product.description ? <p className="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-relaxed text-white/55">{product.description}</p> : null}
                  <div className="mt-3 flex flex-wrap gap-2 text-[11.5px] font-bold">{product.specs.map((s) => <span key={s.id} className="rounded-full bg-white/10 px-3 py-1.5">{s.name} ¥{s.priceYuan} · {stockText(s)}</span>)}</div>
                  <div className="mt-2 flex flex-wrap gap-2 text-[11.5px] font-black"><span className="rounded-full bg-[#c9a227]/20 px-3 py-1.5" style={{ color: GOLD_HI }}>平台抽成 {product.platformCommissionRate}%</span><span className="rounded-full bg-white/10 px-3 py-1.5">已绑定 {product.agents.length} 位合作伙伴</span>{product.deliveryMode === "manual" && product.fields.length > 0 ? <span className="rounded-full bg-white/10 px-3 py-1.5">顾客填：{product.fields.map((f) => f.label).join("、")}</span> : null}</div>
                </div>
                <div className="flex flex-none flex-wrap gap-2"><button type="button" onClick={() => { setEditingProductId(product.id); setProductTab("details"); setVoucherSpecId(null); setMessage(""); }} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-black text-white/80">管理商品</button><button type="button" onClick={() => openBind(product)} className="rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>绑定合作伙伴</button></div>
              </div>
              <div className="mt-4 border-t border-white/10 pt-3">
                <h3 className="text-[12px] font-black text-white/75">已绑定合作伙伴</h3>
                {agentRows(product)}
              </div>
            </article>
          ))}
        </div>
      </>}
      {modal}
    </div>
  );
}
