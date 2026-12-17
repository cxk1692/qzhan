import { PayConnect } from "./PayConnect";
// 收款卡片（后台重整第 5 步，2026-11-02；交接清单「收款卡片」）：每种收款方式一张卡片——开关、一句话说明、设置。
// 打开 = 所有商品都能用，关掉 = 前台所有商品都不再显示（modules/pay_cards.ts）。BBpay 的两把钥匙直接填在卡片里，保存后马上测试连接，
// 测试通过才能打开；钥匙只写不读。收款码上传还是 paymentUploadAlipayQr，官方支付宝还是「支付宝账号」（AlipayAccountsAdmin）。
// 微信支付（虎皮椒）：AppID、AppSecret 填在卡片里，保存后马上测试连接；风险说明的字是服务端给的
// （modules/pay_cards.ts XUNHU_RISK_NOTICE），勾上才能打开。店主手册里有一步一步的开通说明（QzhanGuide.tsx）。
// Stripe: 店主自己的 Stripe 受限密钥填在卡片里（只写不读），测试连接时自动在 Stripe 里建付款通知；风险说明照 Stripe 的禁售规定，
// 勾上才能打开。开通说明在店主手册「Stripe 开通说明」一节（STRIPE_GUIDE_URL）。
// 2026-12-09：页顶一条流程图（选一种 → 设置 → 打开 → 自己付一单），
// 每张卡片写明「要准备 / 适合 / 要注意」和一条小流程（橙色 = 要你动手，蓝色 = 系统自动做）；
// 要另外签约、还没碰过的几种收在「更多收款方式」里（开着的、填过钥匙的不收）。表单和保存的逻辑一行没动。
import { useEffect, useState, type ChangeEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { AlipayAccountsAdmin } from "../AlipayAccountsAdmin";
import { isHostedShop, isSelfHosted } from "../brand";
import { guideUrl, stripeGuideUrl } from "../QzhanGuide";
import type { AdminPage } from "../adminPages";
import { Badge, Button, ConfirmDialog, FlowLegend, FlowSteps, MiniFlow, PageLead, Panel, Skeleton, Toggle, RadioCards, type FlowStep } from "./ui";

const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");
type Card = { kind: string; name: string; methodId: number; on: boolean; allowed: boolean; locked: string; ready: boolean; missing: string; detail: Record<string, unknown> };

type MiniStep = { text: string; state?: "you" | "auto" };
type About = {
  title: string; about: string;
  /** 要准备 / 适合 / 要注意: one line each, in the owner's words */
  need: string; fits: string; mind: string;
  /** how one order goes with this way to pay */
  flow: MiniStep[];
  /** set up apart from the shop (its own contract): folded under 「更多收款方式」 until the owner touches it */
  extra?: boolean;
};
const BY_HAND: MiniStep[] = [{ text: "顾客扫码付款" }, { text: "你点确认到账", state: "you" }, { text: "自动发货", state: "auto" }];
const BY_ITSELF = (pay: string): MiniStep[] => [{ text: pay }, { text: "自动确认", state: "auto" }, { text: "自动发货", state: "auto" }];
const ABOUT: Record<string, About> = {
  qr_alipay: { title: "支付宝收款码", about: "仅限机构允许用于本店线上经营的收款码。顾客扫码付款、上传付款截图，你核对到账后确认。",
    need: "你的支付宝收款码图片（手机截图就行）", fits: "已获准远程收款的商户", mind: "每一单要你自己看一眼钱到了没，再点「确认到账」", flow: BY_HAND },
  qr_wechat: { title: "微信收款码", about: "仅限机构允许用于本店线上经营的收款码。顾客扫码付款、填交易单号，你核对到账后确认。",
    need: "你的微信收款码或经营码图片", fits: "顾客习惯用微信付", mind: "每一单要你自己核对到账，再点「确认到账」", flow: BY_HAND },
  // BBpay 停服: BBpay stops 2027-01-18; from 2027-01-11 this card is locked on every shop (core/bbpay_stop.ts)
  bbpay: { title: "支付宝自动到账（BBpay）", extra: true, about: "BBpay 2027 年 1 月 18 日停止服务，1 月 11 日起本店不再用它收款。还开着的，请在这一页另外打开一种收款方式，不要再新开 BBpay。",
    need: "不用再准备：BBpay 不再接新店", fits: "已经在用的店，用到 1 月 11 日", mind: "1 月 11 日以后顾客看不到这个付款方式；那天之前已经下单的照常确认到账", flow: BY_ITSELF("顾客付款") },
  usdt: { title: "USDT", about: "顾客把 USDT 转到你自己的地址。专业版起能自动确认到账。",
    need: "你自己的 USDT 收款地址，和 1 USDT 算多少元", fits: "顾客在海外、习惯用加密货币", mind: "没开自动确认的话，每一单要你自己核对到账", flow: [{ text: "顾客转账" }, { text: "你点确认到账", state: "you" }, { text: "自动发货", state: "auto" }] },
  alipay_official: { title: "官方支付宝", about: "用你自己的支付宝开放平台应用收款，到账自动确认。", extra: true,
    need: "你自己在支付宝开放平台签约好的应用", fits: "已经有支付宝开放平台应用的店", mind: "签约和审核都在支付宝那边，要先通过下面的自检", flow: BY_ITSELF("顾客付款") },
  xunhu: { title: "微信支付（虎皮椒）", about: "顾客用微信付款，到账自动确认、自动发货。你自己在虎皮椒签约，钱进你自己的微信支付商户号，平台不经手。", extra: true,
    need: "你自己在虎皮椒（xunhupay.com）签约，拿到 AppID 和 AppSecret", fits: "顾客用微信付，又想自动确认", mind: "虎皮椒不许卖游戏充值、虚拟发卡这类东西，卖了会冻结收款。打开前要先读风险说明", flow: BY_ITSELF("顾客微信付款") },
  stripe: { title: "银行卡、Apple Pay（Stripe）", about: "顾客在 Stripe 的付款页用银行卡、Apple Pay、Google Pay 付（你的 Stripe 开了支付宝、微信支付，也会出现），到账自动确认、自动发货。要你自己的 Stripe 账号，钱进你自己的 Stripe，平台不经手。", extra: true,
    need: "你自己的 Stripe 账号和一把受限密钥（中国大陆开不了 Stripe）", fits: "顾客在海外，用银行卡、Apple Pay", mind: "Stripe 禁止转卖 AI 会员、代充这类商品，卖了会关账号。打开前要先读风险说明", flow: BY_ITSELF("顾客在 Stripe 付款") },
};
/** the small tags on a card: why a new owner would pick it */
const TAGS: Record<string, { text: string; tone: "ok" | "warn" | "gold" | "plain" }[]> = {
  qr_alipay: [{ text: "需人工核对", tone: "ok" }],
  qr_wechat: [{ text: "需人工核对", tone: "ok" }],
  bbpay: [{ text: "1 月 18 日停止服务", tone: "warn" }],
  usdt: [{ text: "顾客用 U 付", tone: "gold" }],
};

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => (typeof r.result === "string" ? resolve(r.result.slice(r.result.indexOf(",") + 1)) : reject(new Error("图片读不出来")));
    r.onerror = () => reject(r.error ?? new Error("图片读不出来"));
    r.readAsDataURL(file);
  });
}

export function PayCardsPage({ onGo, onOpenLegacy, guided }: { guided?: boolean; onGo: (page: AdminPage) => void; onOpenLegacy: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-pay-cards"], queryFn: () => api.adminPayCards({}) });
  const [open, setOpen] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: string; ok: boolean; text: string } | null>(null);
  const [confirmOff, setConfirmOff] = useState<Card | null>(null);
  const [form, setForm] = useState({ receiver: "", payUrl: "", bbpayKey: "", bbpaySecret: "" });
  const [xh, setXh] = useState({ appId: "", appSecret: "", risk: false });
  const [sk, setSk] = useState({ key: "", risk: false });
  const [extraOpen, setExtraOpen] = useState(false);
  const refresh = () => { for (const k of ["admin-pay-cards", "admin-payment-methods", "admin-paysettings", "admin-instances", "admin-brief", "storefront"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const say = (kind: string, ok: boolean, text: string) => setMsg({ kind, ok, text });

  const toggleOpen = (c: Card) => {
    if (open === c.kind) { setOpen(""); return; }
    setOpen(c.kind); setMsg(null);
    setForm({ receiver: String(c.detail.receiver ?? ""), payUrl: String(c.detail.payUrl ?? ""), bbpayKey: "", bbpaySecret: "" });
    setXh({ appId: "", appSecret: "", risk: c.detail.riskOk === true });
    setSk({ key: "", risk: c.detail.riskOk === true });
  };

  const switchCard = async (c: Card, on: boolean) => {
    setBusy(c.kind); setMsg(null);
    try {
      const r = await api.adminPayCardSwitch({ kind: c.kind as never, on });
      if (!r.ok) { say(c.kind, false, plain(r.reason)); return; }
      say(c.kind, true, on
        ? `已打开${r.linked ? `，${r.linked} 个商品现在都能用它付款` : "，所有商品都能用它付款"}。${r.legacy ? `有 ${r.legacy} 个商品用的是旧的单独收款设置，没动它们。` : ""}`
        : "已关掉，前台所有商品都不再显示它。已经下单没付的照旧处理。");
    } finally { setBusy(""); setConfirmOff(null); refresh(); }
  };

  const saveQr = async (c: Card, file: File | null, values = form) => {
    setBusy(c.kind); setMsg(null);
    try {
      const r = await api.adminPayCardSave({ kind: c.kind as never, receiver: values.receiver, payUrl: values.payUrl });
      if (!r.ok) { say(c.kind, false, plain(r.reason)); return; }
      if (file) {
        const up = await api.paymentUploadAlipayQr({ mime: file.type, dataBase64: await readFile(file), publicBaseUrl: isHostedShop() ? "" : "https://ai.stargpt.org", which: c.kind === "qr_wechat" ? "wechat" : "alipay" });
        if (!up.ok) { say(c.kind, false, `收款码没传上去：${plain(up.reason)}`); return; }
      }
      if (guided) {
        const activate = await api.adminPayCardSwitch({ kind: c.kind as never, on: true });
        if (!activate.ok) { say(c.kind, false, "资料已保存，收款还没打开。" + plain(activate.reason)); return; }
        say(c.kind, true, activate.legacy ? "已打开。还有商品单独设置了收款，请到「商品」查看。" : "已打开，正在检查收款方式…");
        return;
      }
      say(c.kind, true, file ? "已保存，收款码已更新。" : "已保存。");
    } catch (e) {
      say(c.kind, false, e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); refresh(); }
  };

  const saveBbpay = async (c: Card) => {
    setBusy(c.kind); setMsg(null);
    try {
      const r = await api.adminPayCardSave({ kind: "bbpay", bbpayKey: form.bbpayKey.trim() || undefined, bbpaySecret: form.bbpaySecret.trim() || undefined });
      if (!r.ok) { say(c.kind, false, plain(r.reason)); return; }
      setForm({ ...form, bbpayKey: "", bbpaySecret: "" });
      const t = await api.adminTestInstance({ key: r.instanceKey });
      say(c.kind, t.ok, t.ok ? `${t.reason}。${c.on ? "" : "现在可以打开这张卡片了。"}` : `钥匙已保存，但测试没通过：${t.reason}`);
    } catch (e) {
      say(c.kind, false, e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); refresh(); }
  };

  const saveXunhu = async (c: Card) => {
    setBusy(c.kind); setMsg(null);
    try {
      const riskChanged = xh.risk !== (c.detail.riskOk === true);
      const r = await api.adminPayCardSave({ kind: "xunhu", xunhuAppId: xh.appId.trim() || undefined, xunhuAppSecret: xh.appSecret.trim() || undefined, ...(riskChanged ? { riskAccepted: xh.risk } : {}) });
      if (!r.ok) { say(c.kind, false, plain(r.reason)); return; }
      setXh({ ...xh, appId: "", appSecret: "" });
      const t = await api.adminTestInstance({ key: r.instanceKey });
      say(c.kind, t.ok, t.ok ? `${t.reason}。${xh.risk ? (c.on ? "" : "现在可以打开这张卡片了。第一次用先自己下一笔小单试付。") : "还要读完上面的风险说明并勾选，才能打开。"}` : `已保存，但测试没通过：${t.reason}`);
    } catch (e) {
      say(c.kind, false, e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); refresh(); }
  };

  const saveStripe = async (c: Card) => {
    setBusy(c.kind); setMsg(null);
    try {
      const riskChanged = sk.risk !== (c.detail.riskOk === true);
      const r = await api.adminPayCardSave({ kind: "stripe" as never, stripeKey: sk.key.trim() || undefined, ...(riskChanged ? { riskAccepted: sk.risk } : {}) } as never);
      if (!r.ok) { say(c.kind, false, plain(r.reason)); return; }
      setSk({ ...sk, key: "" });
      const t = await api.adminTestInstance({ key: r.instanceKey });
      say(c.kind, t.ok, t.ok ? `${t.reason}。${sk.risk ? (c.on ? "" : "现在可以打开这张卡片了。第一次用先自己下一笔小单试付。") : "还要读完上面的风险说明并勾选，才能打开。"}` : `已保存，但测试没通过：${t.reason}`);
    } catch (e) {
      say(c.kind, false, e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); refresh(); }
  };

  if (q.isPending) return <Panel><Skeleton lines={5} tall /></Panel>;
  if (!q.data?.ok) return <Panel><p className="adm-prod-muted">收款方式读不到：{plain(q.data?.reason ?? "请刷新")}</p></Panel>;
  const cards = q.data.cards as Card[];

  if (guided) {
    const qr = cards.filter(c => c.allowed && (c.kind === "qr_alipay" || c.kind === "qr_wechat"));
    const picked = qr.find(c => c.kind === open) ?? qr.find(c => c.ready) ?? qr[0];
    const values = picked && open !== picked.kind ? { ...form, receiver: String(picked.detail.receiver ?? ""), payUrl: String(picked.detail.payUrl ?? "") } : form;
    return <div className="adm-start-form">
      {isHostedShop() && <PayConnect onProducts={() => onGo("products")} />}
      {picked && <details><summary>已获准远程经营的收款码 · 人工核对</summary>
        <RadioCards name="选择收款码" value={picked.kind} options={qr.map(c => ({ value: c.kind, label: ABOUT[c.kind]!.title, disabled: !!busy }))}
          onChange={k => { if (picked.kind !== k) toggleOpen(qr.find(c => c.kind === k)!); }} />
        <p>仅可上传收款机构允许用于本店网上交易的经营码。打开后顾客可以扫码付款，每单都要你核对到账，再确认发货。</p>
        <QrForm key={picked.kind} c={picked} guided form={values} setForm={v => { setOpen(picked.kind); setForm(v); }} busy={!!busy}
          onSave={file => void saveQr(picked, file, values)} />
        {msg && <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok}>{msg.text}</p>}
      </details>}
      <div><Button kind="text" onClick={() => onGo("paylib")}>其他收款方式 ›</Button></div>
    </div>;
  }

  const anyReady = cards.some((c) => c.allowed && c.ready);
  const anyLive = cards.some((c) => c.allowed && c.ready && c.on);
  // 更多收款方式: the ones with a contract of their own that this shop has not touched (never one that is on, set up or has a key)
  const folded = (c: Card) => !!ABOUT[c.kind]?.extra && !c.on && !c.ready && !c.detail.hasKey;
  const mainCards = cards.filter((c) => !folded(c)), extraCards = cards.filter(folded);
  const steps: FlowStep[] = [
    { label: "选一种", hint: "先确认商品和签约范围", state: anyReady ? "done" : "on" },
    { label: "点「设置」填好", hint: "照卡片上写的准备", state: anyReady ? "done" : undefined },
    { label: "打开开关", hint: "所有商品都能用它付", state: anyLive ? "done" : anyReady ? "on" : undefined },
    { label: "自己付一单试试", hint: "看看钱到没到", state: anyLive ? "you" : undefined },
  ];
  const renderCard = (c: Card) => {
          const about = ABOUT[c.kind]!;
          const badge = !c.allowed ? <Badge tone="gold">{c.kind === "bbpay" ? "已停止服务" : c.kind === "alipay_official" ? "专业版" : (c.kind === "xunhu" || c.kind === "stripe") && /旗舰版/.test(c.locked) ? "旗舰版" : c.kind === "stripe" && /专业版/.test(c.locked) ? "专业版" : "没有开通"}</Badge>
            : c.on && c.ready ? <Badge tone="ok">收款中</Badge> : c.on ? <Badge tone="warn">开着，没设置好</Badge> : c.ready ? <Badge>关着</Badge> : <Badge>没设置</Badge>;
          const d = c.detail;
          return (
            <Panel key={c.kind} className="adm-pay-card">
              {TAGS[c.kind] && c.allowed ? (
                <div className="adm-pay-tags">
                  {c.allowed ? (TAGS[c.kind] ?? []).map((t) => <Badge key={t.text} tone={t.tone}>{t.text}</Badge>) : null}
                </div>
              ) : null}
              <div className="adm-pay-top">
                <div className="adm-pay-title"><b>{about.title}</b>{badge}</div>
                <Toggle checked={c.on} disabled={!c.allowed || !!busy || (!c.on && !c.ready)} label={`${about.title}${c.on ? "，开着" : "，关着"}`}
                  onChange={(v) => (v ? void switchCard(c, true) : setConfirmOff(c))} />
              </div>
              <p className="adm-pay-about">{about.about}</p>
              <dl className="adm-pay-kv">
                <div><dt>要准备</dt><dd>{about.need}</dd></div>
                <div><dt>适合</dt><dd>{about.fits}</dd></div>
                <div><dt>要注意</dt><dd>{c.kind === "usdt" && d.autoConfirm ? "自动确认到账开着：付完不用你点" : about.mind}</dd></div>
              </dl>
              <MiniFlow steps={c.kind === "usdt" && d.autoConfirm ? BY_ITSELF("顾客转账") : about.flow} />
              {c.allowed && !c.ready ? <p className={c.on ? "adm-prod-warn" : "adm-prod-muted"}>{c.on ? "开着，但顾客还付不了：" : "还差一步："}{c.missing}</p> : null}
              {!c.allowed ? <p className="adm-prod-muted">{c.locked}</p> : null}
              {c.kind === "bbpay" && c.allowed && d.hasKey ? <p className="adm-prod-muted">{d.testKey ? "用的是测试钥匙：不会真的收钱。" : "用的是正式钥匙。"}{d.tested ? "连接测试通过。" : ""}</p> : null}
              {c.kind === "usdt" && (d.addresses as { network: string; address: string }[] | undefined)?.length ? (
                <p className="adm-prod-muted adm-fig">{(d.addresses as { network: string; address: string }[]).map((a) => `${a.network} ${a.address}`).join("　")}</p>
              ) : null}
              {c.kind === "usdt" && c.allowed ? <p className="adm-prod-muted adm-fig">汇率：1 USDT = ¥{String(d.rate ?? "7")}</p> : null}
              {c.kind === "xunhu" && c.allowed && Number((d.riskHits as RiskHits | undefined)?.total ?? 0) > 0 ? <p className="adm-pay-risk-red">你店里有 {(d.riskHits as RiskHits).total} 个在卖的商品可能不符合虎皮椒的协议，点「设置」看是哪几个。</p> : null}
              {c.kind === "stripe" && c.allowed && Number((d.riskHits as RiskHits | undefined)?.total ?? 0) > 0 ? <p className="adm-pay-risk-red">你店里有 {(d.riskHits as RiskHits).total} 个在卖的商品可能是 Stripe 禁止或要先审批的，点「设置」看是哪几个。</p> : null}
              {c.kind === "stripe" && c.allowed && d.hasKey ? <p className="adm-prod-muted">{d.account ? `Stripe 账号：${String(d.account)}${d.country ? `（${String(d.country)}）` : ""}。` : ""}{d.tested ? `连接测试通过，能收${((d.methods as string[] | undefined) ?? []).map((m) => STRIPE_METHOD[m] ?? m).join("、")}。` : ""}{d.riskOk ? "风险说明已勾选。" : "风险说明还没勾。"}</p> : null}
              {c.kind === "xunhu" && c.allowed && d.hasKey ? <p className="adm-prod-muted">{d.tested ? "连接测试通过。" : ""}{d.riskOk ? "风险说明已勾选。" : "风险说明还没勾。"}</p> : null}
              {(c.kind === "bbpay" || c.kind === "alipay_official" || c.kind === "xunhu" || c.kind === "stripe") && c.allowed ? <p className="adm-prod-muted">手续费：{Number(d.feePercent ?? 0) > 0 ? `顾客多付 ${String(d.feePercent)}%` : c.kind === "xunhu" ? "不加，虎皮椒和微信收的手续费你自己承担" : c.kind === "stripe" ? "不加，Stripe 收的手续费你自己承担" : "不加，支付宝收的手续费你自己承担"}</p> : null}
              <div className="adm-pay-actions">
                {!c.allowed ? (/版/.test(c.locked) || (c.kind !== "xunhu" && c.kind !== "stripe") ? <Button kind="text" size="sm" onClick={() => onGo("upgrade")}>看看升级</Button> : null)
                  : c.kind === "usdt" ? <><Button kind="outline" size="sm" onClick={() => onGo("usdt")}>设置收款地址和汇率</Button><Button kind="text" size="sm" onClick={() => onGo("finance")}>阶梯汇率</Button></>
                  : <Button kind="outline" size="sm" onClick={() => toggleOpen(c)} aria-expanded={open === c.kind}>{open === c.kind ? "收起" : "设置"}</Button>}
                {c.kind === "usdt" && c.allowed ? <span className="adm-prod-muted">自动确认到账：{d.autoAllowed ? (d.autoConfirm ? "开着" : "关着（在「USDT 收款」里打开）") : "专业版起可用"}</span> : null}
              </div>

              {open === c.kind && (c.kind === "qr_alipay" || c.kind === "qr_wechat") ? <QrForm c={c} form={form} setForm={setForm} busy={busy === c.kind} onSave={(f) => void saveQr(c, f)} /> : null}
              {open === c.kind && c.kind === "bbpay" ? (
                <div className="adm-pay-form">
                  <label className="adm-field"><span>BBpay 密钥</span><input className="adm-input" type="password" autoComplete="off" value={form.bbpayKey} onChange={(e) => setForm({ ...form, bbpayKey: e.target.value })} placeholder={d.hasKey ? "已填（不显示）。要换就填新的" : "bbp_live_ 开头"} /></label>
                  <label className="adm-field"><span>回调签名密钥</span><input className="adm-input" type="password" autoComplete="off" value={form.bbpaySecret} onChange={(e) => setForm({ ...form, bbpaySecret: e.target.value })} placeholder={d.hasSecret ? "已填（不显示）。要换就填新的" : "whsec_ 开头"} /></label>
                  <p className="adm-prod-muted">两把钥匙都在 BBpay 商户后台拿。保存后马上测试连接，会显示你的 BBpay 有效期。钥匙保存后不再显示，只能换新的。</p>
                  <div><Button kind="primary" size="sm" disabled={busy === c.kind || (!d.hasKey && !form.bbpayKey.trim())} onClick={() => void saveBbpay(c)}>{busy === c.kind ? "正在测试…" : form.bbpayKey.trim() || form.bbpaySecret.trim() ? "保存并测试连接" : "测试连接"}</Button></div>
                </div>
              ) : null}
              {open === c.kind && c.kind === "xunhu" ? (
                <div className="adm-pay-form">
                  {Number((d.riskHits as RiskHits | undefined)?.total ?? 0) > 0 ? <RiskHitList hits={d.riskHits as RiskHits} /> : null}
                  <div className="adm-pay-risk" role="note">
                    <b>打开前请读完</b>
                    <ul>{((d.riskNotice as string[] | undefined) ?? []).map((line) => <li key={line}>{line}</li>)}</ul>
                    <label className="adm-check"><input type="checkbox" checked={xh.risk} onChange={(e) => setXh({ ...xh, risk: e.target.checked })} /> 我读过虎皮椒的协议，我卖的东西不在它禁止的范围里，被冻结的风险由我自己承担</label>
                  </div>
                  <label className="adm-field"><span>AppID</span><input className="adm-input" type="password" autoComplete="off" value={xh.appId} onChange={(e) => setXh({ ...xh, appId: e.target.value })} placeholder={d.hasKey ? "已填（不显示）。要换就填新的" : "虎皮椒后台「支付渠道管理 › 我的支付渠道」里"} /></label>
                  <label className="adm-field"><span>AppSecret</span><input className="adm-input" type="password" autoComplete="off" value={xh.appSecret} onChange={(e) => setXh({ ...xh, appSecret: e.target.value })} placeholder={d.hasSecret ? "已填（不显示）。要换就填新的" : "和 AppID 在同一个地方"} /></label>
                  <p className="adm-prod-muted">回调地址不用填，每笔订单会自动带上。保存后马上测试连接；钥匙保存后不再显示，只能换新的，不要发给任何人，包括我们。怎么签约、在哪拿钥匙：<a href={guideUrl()} target="_blank" rel="noreferrer">店主手册 › 收款</a>。</p>
                  <div><Button kind="primary" size="sm" disabled={busy === c.kind || (!d.hasKey && (!xh.appId.trim() || !xh.appSecret.trim()))} onClick={() => void saveXunhu(c)}>{busy === c.kind ? "正在测试…" : xh.appId.trim() || xh.appSecret.trim() || xh.risk !== (d.riskOk === true) ? "保存并测试连接" : "测试连接"}</Button></div>
                </div>
              ) : null}
              {open === c.kind && c.kind === "stripe" ? (
                <div className="adm-pay-form">
                  {((d.tooWide as string[] | undefined) ?? []).length > 0 ? <div className="adm-pay-risk adm-pay-risk-hits" role="alert"><b>这把密钥的权限给多了：{((d.tooWide as string[] | undefined) ?? []).join("、")}</b><p>收款只要 4 项权限。钥匙一旦泄露，多给的权限能让别人动你的钱或看顾客资料。请按店主手册新建一把只勾那 4 项的受限密钥，填进来测试通过后，到 Stripe 后台删掉这把。</p></div> : null}
                  {Number((d.riskHits as RiskHits | undefined)?.total ?? 0) > 0 ? <RiskHitList hits={d.riskHits as RiskHits} who="Stripe" /> : null}
                  <div className="adm-pay-risk" role="note">
                    <b>打开前请读完</b>
                    <ul>{((d.riskNotice as string[] | undefined) ?? []).map((line) => <li key={line}>{line}</li>)}</ul>
                    <label className="adm-check"><input type="checkbox" checked={sk.risk} onChange={(e) => setSk({ ...sk, risk: e.target.checked })} /> 我读过 Stripe 的规定，我卖的东西 Stripe 允许（要审批的已经批了），账号被关、余额被冻的风险由我自己承担</label>
                  </div>
                  <label className="adm-field"><span>Stripe 受限密钥</span><input className="adm-input" type="password" autoComplete="off" value={sk.key} onChange={(e) => setSk({ ...sk, key: e.target.value })} placeholder={d.hasKey ? `已填（${String(d.keyHint ?? "不显示")}）。要换就填新的` : "rk_live_ 开头"} /></label>
                  <p className="adm-prod-muted">只要这一把钥匙：付款通知不用自己建，测试连接时我们会在你的 Stripe 里自动建好（地址是你的店铺网址）。测试密钥（_test_）不能用。钥匙保存后不再显示，只能换新的，不要发给任何人，包括我们。怎么开 Stripe、建受限密钥要勾哪几项：<a href={stripeGuideUrl()} target="_blank" rel="noreferrer">店主手册 › Stripe 开通说明</a>。</p>
                  <div><Button kind="primary" size="sm" disabled={busy === c.kind || (!d.hasKey && !sk.key.trim())} onClick={() => void saveStripe(c)}>{busy === c.kind ? "正在测试…" : sk.key.trim() || sk.risk !== (d.riskOk === true) ? "保存并测试连接" : "测试连接"}</Button></div>
                </div>
              ) : null}
              {open === c.kind && (c.kind === "bbpay" || c.kind === "xunhu" || c.kind === "stripe" ? !!d.instanceKey : c.kind === "alipay_official") ? <FeeForm c={c} onDone={(ok, text) => { say(c.kind, ok, text); if (ok) refresh(); }} /> : null}
              {open === c.kind && c.kind === "alipay_official" ? <div className="adm-pay-form adm-pay-legacy"><AlipayAccountsAdmin /></div> : null}
              {msg && msg.kind === c.kind ? <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
            </Panel>
          );
  };

  return (
    <div className="adm-prod">
      <PageLead title="顾客怎么付钱给你">钱由顾客直接付给你，Q站 不经手。先确认收款机构接受本店网址与商品，再开启获批渠道。</PageLead>
      {isHostedShop() && <PayConnect onProducts={() => onGo("products")} />}
      <h2>其他收款方式</h2>
      <FlowSteps name="四步" steps={steps} />
      <div className="adm-pay-cards">
        {mainCards.map(renderCard)}
      </div>
      <FlowLegend />
      {extraCards.length ? (
        <div className="adm-pay-more">
          <button type="button" className="adm-pay-more-btn jelly-press" aria-expanded={extraOpen} onClick={() => setExtraOpen((v) => !v)}>
            <b>更多收款方式</b>
            <span>{extraCards.map((c) => ABOUT[c.kind]!.title).join("、")}：要更高的套餐，或者要你自己先签约</span>
            <em>{extraOpen ? "收起" : "展开 ›"}</em>
          </button>
          {extraOpen ? <div className="adm-pay-cards">{extraCards.map(renderCard)}</div> : null}
        </div>
      ) : null}
      {q.data.payIpCheck ? (
        <details className="adm-moreset adm-pay-note">
          <summary>防代付是什么（已经替你开着）</summary>
          <div className="adm-moreset-body"><p className="adm-prod-muted">防代付：顾客要在下单时的同一个网络里付款（自动确认到账的收款方式：支付宝自动确认、官方支付宝、微信支付、Stripe、USDT 自动到账）。换了网络（比如手机从 Wi-Fi 换成流量）会提示重新下单，免得骗子把你的付款链接转给别人付、拿你的收款账户洗钱。收款码不受影响。{isSelfHosted() ? "不想要可以在「风控」里关掉。" : ""}</p></div>
        </details>
      ) : null}
      <p className="adm-prod-foot"><Button kind="text" size="sm" onClick={onOpenLegacy}>全部收款方式（高级）</Button></p>
      <ConfirmDialog open={!!confirmOff} title={`关掉「${confirmOff ? ABOUT[confirmOff.kind]!.title : ""}」？`} reversible busy={!!busy}
        consequence={"关掉以后，前台所有商品都不再显示这种付款方式。\n已经下单还没付的订单照旧处理。"} confirmLabel="关掉"
        onConfirm={() => confirmOff && void switchCard(confirmOff, false)} onCancel={() => setConfirmOff(null)} />
    </div>
  );
}

type RiskHits = { total: number; items: { id?: number; name: string; why: string }[] };
const STRIPE_METHOD: Record<string, string> = { card: "银行卡", alipay: "支付宝", wechat_pay: "微信支付" };
function RiskHitList({ hits, who = "虎皮椒" }: { hits: RiskHits; who?: "虎皮椒" | "Stripe" }) {
  return (
    <div className="adm-pay-risk adm-pay-risk-hits" role="alert">
      {who === "Stripe" ? <b>你店里这 {hits.total} 个商品看着像 Stripe 不收的，结账时不会显示 Stripe</b> : <b>你店里这 {hits.total} 个商品可能不符合虎皮椒的协议</b>}
      <ul>{hits.items.map((h) => <li key={`${h.name}|${h.why}`}><span className="adm-pay-risk-name">{h.id ? `#${h.id} ` : ""}{h.name}</span>：{h.why}</li>)}</ul>
      {hits.total > hits.items.length ? <p>还有 {hits.total - hits.items.length} 个没列出来。</p> : null}
      {who === "Stripe"
        ? <p>Stripe 不许卖的东西用 Stripe 收款，账号会被关、余额会被冻结，所以这些商品的顾客只看到别的付款方式（收款码、BBpay、USDT 等），其他商品照常可以用 Stripe。觉得挡错了（比如 Stripe 已经书面批准你卖），把商品编号和理由推特私信 <a href="https://github.com/sanqian30006688/qzhan/issues" target="_blank" rel="noreferrer">@yourname</a>，我们人工复核。</p>
        : <p>这些商品用虎皮椒收款，可能被冻结收款、余额不退。请先向机构确认整店准入条件和获批商品，未经允许不要开启。</p>}
    </div>
  );
}

/** 手续费 on the card itself: the rate createGatewayPayment charges, and the shop's checkout shows it before the customer pays */
function FeeForm({ c, onDone }: { c: Card; onDone: (ok: boolean, text: string) => void }) {
  const [v, setV] = useState(String(c.detail.feePercent ?? 0));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const n = Number(v.trim());
    if (v.trim() === "" || !Number.isFinite(n) || n < 0 || n > 30) { onDone(false, "手续费率要填 0 到 30 之间的数字"); return; }
    setBusy(true);
    try {
      const r = await api.adminPayCardSave({ kind: c.kind as never, feePercent: n });
      onDone(r.ok, r.ok ? (n > 0 ? `已保存：顾客付款时多付 ${n}%。` : "已保存：不加手续费。") : r.reason.replace(/^[a-z_]+:\s*/, ""));
    } catch (e) { onDone(false, e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <div className="adm-pay-form">
      <label className="adm-field"><span>手续费率（%）</span><input className="adm-input" inputMode="decimal" aria-label="手续费率" value={v} onChange={(e) => setV(e.target.value)} /></label>
      <p className="adm-prod-muted">顾客实付 = 订单金额 ×（1 + 费率）。比如填 2，¥100 的订单顾客付 ¥102。填 0 就不加，付款页会写明。已经打开付款页的订单不变。</p>
      <div><Button kind="primary" size="sm" disabled={busy} onClick={() => void save()}>{busy ? "正在保存…" : "保存手续费"}</Button></div>
    </div>
  );
}

function QrForm({ c, form, setForm, busy, onSave, guided }: { guided?: boolean; c: Card; form: { receiver: string; payUrl: string; bbpayKey: string; bbpaySecret: string }; setForm: (f: typeof form) => void; busy: boolean; onSave: (file: File | null) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    setFile(f);
    setPreview(f ? URL.createObjectURL(f) : "");
  };
  const qr = preview || String(c.detail.qrUrl ?? "");
  return (
    <div className="adm-pay-form">
      <div className="adm-pay-qr">
        <span className="adm-pay-qr-img">{qr ? <img src={qr} alt="收款码" /> : "还没有收款码"}</span>
        <label className="adm-field"><span>{qr ? "换一张收款码" : "上传收款码"}（PNG / JPG / WebP，2MB 以内）</span><input type="file" accept="image/png,image/jpeg,image/webp" onChange={pick} /></label>
      </div>
      <label className="adm-field"><span>收款人（顾客付款时核对用，可以打码，比如「张*」）</span><input className="adm-input" value={form.receiver} onChange={(e) => setForm({ ...form, receiver: e.target.value })} /></label>
      {!guided && c.kind === "qr_alipay" ? <label className="adm-field"><span>支付宝收款链接（可不填，手机上点它直接打开支付宝）</span><input className="adm-input" value={form.payUrl} onChange={(e) => setForm({ ...form, payUrl: e.target.value })} placeholder="https://qr.alipay.com/…" /></label> : null}
      {guided && file && file.size > 2 * 1024 * 1024 && <p role="alert">图片超过 2 MB，请换一张小一点的。</p>}
      <div><Button kind="primary" size={guided ? "md" : "sm"} disabled={busy || (guided && (!qr || !form.receiver.trim() || (file?.size ?? 0) > 2 * 1024 * 1024))} onClick={() => onSave(file)}>{busy ? "正在保存…" : guided ? "保存并给所有商品打开收款" : "保存"}</Button></div>
    </div>
  );
}
