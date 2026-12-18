// 套餐开关 (B 端清单第 3 步): the strip at the top of a hosted shop's admin — plan, paid-until, and what happens
// when it has run out. aiqq.io (no hosted-shop mark) shows nothing.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { isHostedShop, QZHAN_CONTACT_X, QZHAN_PROJECT_URL, QZHAN_SOURCE_URL } from "./brand";
import { hostedPausedFeatures } from "./adminPages";
import { kycWhen } from "./qzKyc";

const day = (t: number) => new Date(t).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
const fen = (n: number) => `${n < 0 ? "-" : ""}¥${(Math.abs(n) / 100).toFixed(2)}`;
const pct = (bp: number) => `${bp / 100}%`;

export function PlanBar() {
  const hosted = isHostedShop();
  const q = useQuery({ queryKey: ["admin-plan"], queryFn: () => api.adminPlanStatus({}), enabled: hosted, refetchInterval: 600_000 });
  const d = q.data;
  if (!hosted || !d?.ok || !d.hosted) return null;
  // 单店版: no plan, nothing to renew, no 禁售清单 to accept; only the products that hit the owner's own 禁售词
  if (d.selfHosted) return d.review.length ? (
    <div role="status" className="mb-4 rounded-[14px] border border-amber-300/40 bg-amber-300/10 px-4 py-2.5 text-[12.5px] text-amber-100">
      <p>{d.review.length} 个商品碰到了你在「风控 › 禁售词」里设的词，先下架了。改掉商品里的这个词，或者去「风控」把这个词删掉，再到商品页重新上架：</p>
      {d.review.map((r) => <p key={r.specId} className="text-white/70">#{r.specId} {r.name}（{r.words.join("、")}）</p>)}
    </div>
  ) : null;
  // 续费 on the Q站 官网 (2026-11-04): from 14 days before paid-until, or once it has run out
  // 预存 + 按单手续费 (2026-11-29): a shop on fees has no paid-until to renew; it speaks up when its balance is low or ran out
  const fee = d.fee?.on ? d.fee : null;
  const soon = !fee && d.hasState && d.expiresAt > 0 && (d.stage !== "active" || d.expiresAt - Date.now() < 14 * 86_400_000);
  const feeLow = !!fee && (fee.emptyAt > 0 || fee.balanceFen < fee.lowFen);
  const warn = d.stage !== "active" || d.stale || soon || feeLow;
  const lines: string[] = [];
  if (!d.hasState) lines.push("还没收到授权状态，先按轻量版运行。");
  else if (fee) lines.push(fee.emptyAt ? `${d.planName} · 按单付费 · 余额 ${fen(fee.balanceFen)}，${day(fee.emptyAt)} 用完了：用完 7 天后停止接新订单（已付款的订单照样发货），充值马上恢复。` : `${d.planName} · 按单付费 · 余额 ${fen(fee.balanceFen)}${feeLow ? `，不到 ${fen(fee.lowFen)}，请充值` : ""}`);
  else lines.push(`${d.planName} · ${d.stageText}${d.expiresAt ? ` · 到期 ${day(d.expiresAt)}` : ""}`);
  if (d.hasState && d.stale) lines.push("授权状态超过 72 小时没更新（连不上总控台），店照常开，请联系我们。");
  return (
    <>
      {!d.aupAccepted ? <AupCard version={d.aupVersion} text={d.aupText} changed={d.aupChanged} /> : null}
      {d.review.length ? (
        <div role="status" className="mb-4 rounded-[14px] border border-amber-300/40 bg-amber-300/10 px-4 py-2.5 text-[12.5px] text-amber-100">
          <p>{d.review.length} 个商品碰到了平台的关键词，已下架，等平台人工审核（审核通过后你再上架就行）：</p>
          {d.review.map((r) => <p key={r.specId} className="text-white/70">#{r.specId} {r.name}（{r.words.join("、")}）</p>)}
        </div>
      ) : null}
      {d.kycPending ? (
        <div role="status" className="mb-4 rounded-[14px] border border-[#c9a227]/50 bg-[#c9a227]/10 px-4 py-3 text-[12.5px] text-white/85">
          <p className="text-[14px] font-black text-white">店铺还没对顾客开放：等实名认证</p>
          <p className="mt-1 text-white/70">顾客打开店铺看到的是「即将开业」，还不能下单；你自己登录着能看到店铺，可以先上架商品、接好收款。我们会联系你完成实名认证，通过后马上开放；也可以推特私信 <a className="underline" href="https://github.com/sanqian30006688/qzhan/issues" target="_blank" rel="noreferrer">@yourname</a>。</p>
        </div>
      ) : null}
      {/* 卖满 N 单再实名: the shop reached N orders or the amount without 实名, or we asked early — the owner gets in touch; the shop keeps selling */}
      {!d.kycPending && (d.kycDue ?? 0) > 0 ? (
        <div role="status" className="mb-4 rounded-[14px] border border-[#c9a227]/50 bg-[#c9a227]/10 px-4 py-3 text-[12.5px] text-white/85">
          <p className="text-[14px] font-black text-white">请完成实名认证</p>
          <p className="mt-1 text-white/70">请推特私信 <a className="underline" href="https://github.com/sanqian30006688/qzhan/issues" target="_blank" rel="noreferrer">@yourname</a> 联系我们完成实名认证，我们也会联系你。店铺照常营业。</p>
          <p className="mt-1 text-white/50">按服务条款，店铺{kycWhen(d.kycDue ?? 0, d.kycDueYuan ?? 0)}以后（哪个先到算哪个），或者我们请你提前完成时，需要完成实名认证。</p>
        </div>
      ) : null}
      {/* the plan and paid-until are under the shop's name in the menu (后台重整第 2 步); this strip only speaks up when something is wrong */}
      {warn || !d.hasState ? (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[14px] border border-amber-300/40 bg-amber-300/10 px-4 py-2.5 text-[12.5px] text-amber-100">
          <div className="min-w-0 flex-1">{lines.map((l) => <p key={l}>{l}</p>)}</div>
          {soon && d.renewUrl ? <a href={d.renewUrl} target="_blank" rel="noreferrer" className="rounded-lg bg-[#c9a227] px-3 py-1.5 font-bold text-black">去续费</a> : null}
          {feeLow && fee?.topupUrl ? <a href={fee.topupUrl} target="_blank" rel="noreferrer" className="rounded-lg bg-[#c9a227] px-3 py-1.5 font-bold text-black">去充值</a> : null}
        </div>
      ) : null}
    </>
  );
}


/** 合规: the owner reads and accepts the 禁售清单 before changing anything (the server refuses changes until then). */
function AupCard({ version, text, changed }: { version: string; text: string; changed: string }) {
  const qc = useQueryClient();
  const [agree, setAgree] = useState(false);
  const [msg, setMsg] = useState("");
  const accept = useMutation({
    mutationFn: () => api.adminAcceptAup({ version }),
    onSuccess: (r) => { if (r.ok) void qc.invalidateQueries({ queryKey: ["admin-plan"] }); else setMsg(r.reason.replace(/^[a-z_]+:\s*/, "")); },
  });
  return (
    <div className="mb-4 rounded-[14px] border border-[#c9a227]/50 bg-[#c9a227]/10 p-4 text-[12.5px] text-white/85">
      <p className="text-[14px] font-black text-white">请先阅读并同意《可接受使用政策（禁售清单）》{version}</p>
      <p className="mt-1 text-white/60">同意之前，后台只能查看，不能修改。</p>
      {changed ? <p className="mt-2 text-white">{changed}</p> : null}
      <div className="mt-3 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-[10px] bg-black/30 p-3 leading-relaxed">{text}</div>
      <label className="mt-3 flex items-center gap-2"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />我已阅读并同意，我的店铺不卖上面这些东西</label>
      {msg ? <p role="alert" className="mt-2 text-red-300">{msg}</p> : null}
      <button type="button" disabled={!agree || accept.isPending} onClick={() => accept.mutate()} className="mt-3 rounded-lg bg-[#c9a227] px-4 py-1.5 font-bold text-black disabled:opacity-50">同意</button>
    </div>
  );
}

// 升级套餐 (后台重整第 1 步): what the shop has now, and each feature it does not have yet with the plan that has it.
// Features outside the plan are not in the menu any more; they are all here.
const FEATURE_DESC: Record<string, string> = {
  theme_starry: "商城版的配色：深蓝紫底加星空。",
  theme_jelly: "商城版的配色：高饱和糖果色。",
  theme_mono: "商城版的配色：黑白灰、极简高级。",
  theme_macaron: "商城版的配色：柔和马卡龙色块。",
  tpl_classic: "店铺样式「商城版」：分类、商品页、购物车齐全的多页商城。",
  tpl_show: "店铺样式「橱窗版」：商品排成卡片，有搜索、分类和「卖得最好」。",
  tpl_menu: "店铺样式「价目单版」：像一张价目表，每个商品的规格和价格一眼列全。",
  agent_perm: "管合作伙伴能做什么、分级别、收保证金。",
  agent_domains: "合作伙伴可以用自己的域名开分站。",
  wholesale_prices: "按商品给每个批发商单独定价。",
  coupons: "发优惠券、满减和限量券，拉新和回头客都用得上。",
  cart: "顾客一次买好几样，一起付款。",
  agents: "找合作伙伴帮你卖：每个合作伙伴有自己的店面和价格，按周结算。",
  wholesalers: "给批发商开账户，预存余额、按折扣拿货。",
  rich_content: "商品详情可以放图文，首页放轮播横幅和公告。",
  i18n: "店铺和商品有英文版，海外顾客也看得懂。",
  usdt_auto: "顾客付 USDT 后自动确认到账，不用你一笔一笔核对。",
  alipay_official: "接你自己的官方支付宝，顾客付完自动确认。",
  child_agents: "合作伙伴还能发展下级合作伙伴，层层分成。",
  gpt_auto: "ChatGPT 会员自动代充，不用人工操作。",
  sourced: "从平台选品池挑商品来卖，手动发货。",
  ai_operator: "给 AI 助手一把专用钥匙，让它帮你上架商品、放卡密。",
  referral: "顾客分享链接带来新订单，按比例给他奖励。",
  lottery: "下单后抽奖，提高回头率。",
  ai_support: "AI 客服自动回答顾客问题，24 小时在线。",
  bbpay: "顾客用支付宝付款，付完自动确认发货（要你自己的支付宝签约订单码支付或网站支付）。",
};

// the 官网's prices (modules/qzhan_sales.ts QZ_PLANS / QZ_ADDONS; the 官网 works out the real amount)
// (2026-11-20: 专业版 188 / 旗舰版 388; BBpay is in every plan now, so it is no longer sold as an add-on)
const UPGRADES = [{ plan: "pro", name: "专业版", month: 188 }, { plan: "flagship", name: "旗舰版", month: 388 }];
// AI 客服: 专业版、旗舰版自带 since 2026-12-05, so nothing is sold here any more
const ADDON_BUYS: { key: string; name: string; month: number; plans: string[] }[] = [];

export function UpgradePage() {
  const q = useQuery({ queryKey: ["admin-plan"], queryFn: () => api.adminPlanStatus({}), enabled: isHostedShop(), staleTime: 60_000 });
  const d = q.data;
  if (!isHostedShop() || (d?.ok && !d.hosted)) return <p className="text-[14px] text-white/60">这里只在托管店里显示。</p>;
  if (q.isPending) return <p className="text-[14px] text-white/60">正在读套餐…</p>;
  if (!d?.ok) return <p className="text-[14px] text-white/60">读不到套餐信息{d?.reason ? `（${d.reason.replace(/^[a-z_]+:\s*/, "")}）` : ""}，请刷新，或者用所有者账号登录再看。</p>;
  // a feature that is paused for hosted shops (抽奖) is neither sold nor listed as 已经有
  if (d.selfHosted) return <AboutSelfHosted />;
  const paused = hostedPausedFeatures();
  const shown = d.features.filter((f) => !paused.has(f.key));
  // 功能挂件: a widget in no tier and not sold (未发布) is not offered
  const locked = shown.filter((f) => !f.allowed && (f.plan || f.addon));
  const on = shown.filter((f) => f.allowed);
  // 升级 / 加购 on the Q站 官网 (第 3 步): the plans above this one and the add-ons this plan can take; paid there, done by itself
  const lifetime = d.expiresAt - Date.now() > 50 * 365 * 86_400_000;
  const rank = ["lite", "basic", "pro", "flagship"].indexOf(d.plan);
  const ups = d.upgradeUrl ? UPGRADES.filter((u) => ["lite", "basic", "pro", "flagship"].indexOf(u.plan) > rank) : [];
  const adds = d.upgradeUrl ? ADDON_BUYS.filter((a) => a.plans.includes(d.plan) && locked.some((f) => f.key === a.key)) : [];
  return (
    <div>
      <h1 className="font-display text-[26px] font-black">升级套餐</h1>
      <div className="mt-3 rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
        <p className="text-[13px] text-white/55">现在的套餐</p>
        <p className="mt-1 text-[20px] font-black">{d.planName}</p>
        <p className="mt-1 text-[13px] text-white/60">{d.stageText}{d.expiresAt ? ` · 到期 ${day(d.expiresAt)}` : ""}</p>
        {on.length ? <p className="mt-2 text-[13px] text-white/60">已经有：{on.map((f) => f.label).join("、")}</p> : null}
        {d.fee?.on ? <p className="mt-1 text-[13px] text-white/60">按单付费：每卖出一单，按实付金额扣 {pct(d.fee.rateBp)}，没有到期日</p>
          : lifetime ? <p className="mt-1 text-[13px] text-white/60">永久使用，不用续费</p> : d.renewUrl ? <a href={d.renewUrl} target="_blank" rel="noreferrer" className="mt-3 inline-block rounded-lg bg-[#c9a227] px-4 py-1.5 text-[13px] font-bold text-black">在 Q站 官网续费（月付 / 年付）</a> : null}
        {!d.fee?.on && !d.fee?.next && !lifetime && d.fee?.topupUrl ? <p className="mt-2 text-[12.5px] text-white/50">也可以换成按单付费：预存 ¥100，没有月费，每卖出一单扣 1%–3%。<a className="underline" href={`${d.fee.topupUrl}&mode=tofee`} target="_blank" rel="noreferrer">看看</a></p> : null}
      </div>
      {ups.length || adds.length ? (
        <div className="mt-3 rounded-[18px] border border-[#c9a227]/40 bg-[#c9a227]/[0.06] p-4">
          <p className="text-[15px] font-black">升级 / 加购</p>
          <p className="mt-1 text-[13px] leading-relaxed text-white/60">{d.fee?.on ? "按单付费的店换更高的档位不用补钱，以后每单按新档位扣；AI 客服在专业版、旗舰版累计流水满 ¥1 万后免费打开。" : lifetime ? "按月或按年付差价；不续了就回到现在的套餐（永久），店铺照常营业。" : "只补差价：每月差多少 × 剩下的月数，到期日不变。"}在 Q站 官网办，几分钟内自动打开。</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {ups.map((u) => <a key={u.plan} href={`${d.upgradeUrl}&plan=${u.plan}`} target="_blank" rel="noreferrer" className="rounded-lg bg-[#c9a227] px-4 py-1.5 text-[13px] font-bold text-black">升级到{u.name}{d.fee?.on ? `（每单 ${u.plan === "pro" ? "2%" : "3%"}）` : `（¥${u.month}/月）`}</a>)}
            {(d.fee?.on ? [] : adds).map((a) => <a key={a.key} href={`${d.upgradeUrl}&addon=${a.key}`} target="_blank" rel="noreferrer" className="rounded-lg border border-[#c9a227] px-4 py-1.5 text-[13px] font-bold text-[#e3c766]">加购{a.name}（¥{a.month}/月）</a>)}
          </div>
        </div>
      ) : null}
      {locked.length ? (
        <>
          <p className="mt-5 text-[14px] text-white/70">升级以后还能用这些：</p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {locked.map((f) => (
              <div key={f.key} className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
                <p className="text-[15px] font-black">{f.label}</p>
                <p className="mt-1 text-[13px] leading-relaxed text-white/60">{FEATURE_DESC[f.key] ?? ""}</p>
                <p className="mt-2 text-[13px] font-bold text-[#e3c766]">{f.plan ? `${f.plan}起就有` : ""}{f.plan && f.addon ? "，" : ""}{f.addon ? (f.plan ? "也可以单独加购" : "单独加购") : ""}</p>
              </div>
            ))}
          </div>
        </>
      ) : <p className="mt-5 text-[14px] text-white/70">所有功能都已经打开了。</p>}
    </div>
  );
}

/** 单店版 「关于」: what this shop runs, and GPL-3.0's Appropriate Legal Notices (copyright, no warranty, the licence and where the
 *  source is). ADDITIONAL-TERMS.md 1 asks a redistributor to keep this page as it is. */
function AboutSelfHosted() {
  const v = useQuery({ queryKey: ["healthz"], queryFn: async () => ((await (await fetch("/healthz")).json()) as { release?: string }).release ?? "", staleTime: 600_000 });
  const link = (href: string, text: string) => <a href={href} target="_blank" rel="noopener" className="underline">{text}</a>;
  return (
    <div>
      <h1 className="font-display text-[26px] font-black">关于</h1>
      <div className="mt-3 rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
        <p className="text-[20px] font-black">由 Q站 搭建 · 单店版</p>
        <p className="mt-1 text-[13px] leading-relaxed text-white/60">这家店装在你自己的服务器上：没有套餐、没有到期日，所有功能都开着，不用续费。{v.data ? `现在的版本：${v.data}。` : ""}</p>
        <p className="mt-2 text-[13px] leading-relaxed text-white/60">Q站 的介绍和使用说明：{link(QZHAN_PROJECT_URL, QZHAN_PROJECT_URL.replace(/^https:\/\//, ""))}</p>
      </div>
      <div className="mt-3 rounded-[18px] border border-white/10 bg-white/[0.04] p-4 text-[13px] leading-relaxed text-white/60">
        <p className="text-[15px] font-black text-white/85">版权和开源许可</p>
        <p className="mt-1">Copyright (C) 2026 STARRY AI AGENT LLC</p>
        <p className="mt-1">Q站 是自由软件：你可以按 GNU 通用公共许可证第 3 版（GPL-3.0）和它的附加条款使用、修改和转发。本程序不提供任何担保，详见许可证。</p>
        <p className="mt-1">把这套程序（或改过的版本）转给别人时，要保留店铺页面上的「由 Q站 搭建」和本页的说明。</p>
        <p className="mt-2">{link(`${QZHAN_SOURCE_URL}/blob/main/LICENSE`, "许可证全文")} · {link(`${QZHAN_SOURCE_URL}/blob/main/ADDITIONAL-TERMS.md`, "附加条款")} · {link(QZHAN_SOURCE_URL, "源代码")}</p>
      </div>
      <div className="mt-3 rounded-[18px] border border-white/10 bg-white/[0.04] p-4 text-[13px] leading-relaxed text-white/60">
        <p className="text-[15px] font-black text-white/85">反馈和交流</p>
        <p className="mt-1">有建议、想交流用法，到推特找 Q站 的作者：{link(QZHAN_CONTACT_X, `@${QZHAN_CONTACT_X.split("/").pop()}`)}</p>
        <p className="mt-1">程序出了问题，也可以到 GitHub {link(`${QZHAN_SOURCE_URL}/issues`, "提问")}。别贴钥匙、密码和顾客的资料；安全问题请私下说（{link(`${QZHAN_SOURCE_URL}/security`, "怎么私下说")}）。</p>
      </div>
    </div>
  );
}
