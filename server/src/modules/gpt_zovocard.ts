// GPT 自动代充 · ZovoCard: one GptEngine (the contract and the shared part are in gpt_auto.ts, the calls in providers/zovocard.ts).
// ZovoCard does the paying: from the owner's balance there, with one of the owner's ZovoCard cards, and it switches the renewal off itself.
// Here a card is picked, the customer's account is looked at and priced, the order is sent once, and ZovoCard is asked how it went.
// - The session goes to ZovoCard and nowhere else, in memory only. Of what comes back about the customer, a masked address is kept.
// - One order here is one number there (client_request_id), written down before the order is sent. ZovoCard answers the same number with the
//   same order, so sending it again after a clear "not now" can't buy twice. A new number comes only from a person: 「重新办理」 or a new session.
// - No clear answer: the order list is read once. Not found there = 结果未知: a person looks, nothing is sent again.
// - Never more than expected: an account that already pays, no quote, another currency or a price above ZovoCard's own range go to a person.
// - No card is opened and no card is topped up from here: without a usable card the line waits for the owner.
import { createHash } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { StepResult } from "../plugins/types";
import { microsToUsd } from "../providers/orbitcard";
import { classifyZovo, zovo, zovoCredential, type ZovoCard, type ZovoCreds, type ZovoOrder, type ZovoResult } from "../providers/zovocard";
import * as schema from "../schema";
import type { Ctx } from "../space-sdk";
import type { GptCheck, GptEngine, GptRun, GptTools } from "./gpt_auto";

type Step = typeof schema.fulfillmentSteps.$inferSelect;
type Order = typeof schema.orders.$inferSelect;
type Instance = typeof schema.apiInstances.$inferSelect;
type Row = typeof schema.gptAutoOrders.$inferSelect;
type Pause = { reason: string; since: number };

const TYPE = "zovocard";
/** A product's plan code: "zovo-plus" = ZovoCard's plan "plus". */
const PREFIX = "zovo-";
const MIN = 60_000;
/** job_state: the balance when the line stopped for money / how the last orders ended */
const BALANCE = "gpt_zovo_balance";
const RESULTS = "gpt_zovo_results";
const now = () => Date.now();

/** What ZovoCard calls an account without a paid plan. Any other word means there is one, and a person looks. */
const FREE_ACCOUNT = /^(|free|none|guest)$/;
/** Final and not done. Everything else that isn't "completed" is still on its way. */
const ENDED: Record<string, string> = { declined: "付款被拒", failed_precharge: "付款前就停了，没有扣款", cancelled: "订单被取消", failed: "失败" };
/** A card's refusals that are over by themselves. */
const CARD_BUSY = new Set(["CARD_IN_USE", "CARD_FUNDING_BUSY", "CARD_COOLING_DOWN", "CARD_SELECTION_LOCKED"]);

/** An answer that isn't about one order (the key, the account, the connection), in the owner's words. */
function why(r: ZovoResult): string {
  const code = (r.errorCode ?? "").toUpperCase();
  const said = r.detail ? `：${r.detail}` : "";
  switch (classifyZovo(r)) {
    case "auth":
      if (code === "ACCOUNT_UNAVAILABLE") return "ZovoCard 说这个账户现在不能用（是子账户，或者被限制了），请联系 ZovoCard 客服";
      return r.status === 401 ? "ZovoCard 不认这把钥匙：要贴的是 App Secret（sk_ 开头），看看有没有贴错、这把密钥有没有停用"
        : "ZovoCard 没让这台服务器进：到它的「开发者」页面，把这把密钥的「IP 白名单」填上这台服务器的公网 IP";
    case "access":
      return code === "GPT_DIRECT_ACCESS_DENIED" ? "ZovoCard 还没给你的账户开通 GPT 直充 API：在 ZovoCard 提交「工单」申请，等它开通" : `ZovoCard 说这个账户或密钥没有权限${said}`;
    case "balance": return code === "RECHARGE_REQUIRED" ? "ZovoCard 账户还没有到账的充值，要先充值" : "ZovoCard 账户余额不够，要先充值";
    case "paused": return "ZovoCard 现在暂停 GPT 直充，过一会儿再试";
    case "blocked": return "ZovoCard 的网站防护挡住了这台服务器，过一会儿再试；一直这样就联系 ZovoCard 客服";
    case "rate": return "请求太多，过一分钟再试";
    default:
      if (/^network:/.test(r.error ?? "")) return `连不上 ZovoCard（${(r.error ?? "").replace(/^network:\s*/, "")}），过一会儿再试`;
      return `ZovoCard 回答 ${r.error ?? "看不懂的内容"}${said}`;
  }
}
/** ZovoCard won't sell this plan to this ChatGPT account. */
function accountNo(r: ZovoResult): string {
  return (r.errorCode ?? "").toUpperCase() === "GPT_PLAN_ALREADY_ACTIVE"
    ? "这个 ChatGPT 账号的会员还没到期，没有下单。请和顾客商量：等到期再办，或者人工办理、退款"
    : `ZovoCard 说这个 ChatGPT 账号办不了这个套餐（${r.detail || r.errorCode || "没说原因"}），没有下单。请人工办理或退款`;
}
/** Tells "sent with this key" from "the key was changed since", without keeping the key. */
const keyMark = (apiKey: string) => createHash("sha256").update(`gpt-zovocard:${apiKey}`).digest("hex").slice(0, 12);

export function zovoEngine(t: GptTools): GptEngine {
  const credsOf = (ctx: Ctx, inst: Instance): ZovoCreds => { const c = t.credsOf(ctx, inst); return { apiKey: c.apiKey, baseUrl: c.baseUrl }; };

  /** 测试连接: the balance, the plans on sale and the owner's cards. Nothing is created. */
  async function check(ctx: Ctx, inst: Instance): Promise<GptCheck> {
    const c = credsOf(ctx, inst);
    const no = (note: string, balanceUsd = ""): GptCheck => ({ ok: false, note, balanceUsd, plans: [] });
    if (!c.apiKey) return no("还没填钥匙");
    if (/^ak_/i.test(c.apiKey)) return no("贴的是 App ID（ak_ 开头），要贴 App Secret（sk_ 开头）。App Secret 只在创建密钥时显示一次，没留下就重新创建一把");
    const bal = await zovo.balance(c);
    if (bal.spendableMicros == null) return no(why(bal.r));
    const usd = microsToUsd(bal.spendableMicros);
    // the usual thing missing on a new account is the 直充 permission: without it even a pre-check is refused
    const gate = await zovo.mayOrder(c);
    if (["auth", "access", "balance", "paused"].includes(classifyZovo(gate))) return no(`钥匙是对的。${why(gate)}`, usd);
    const pl = await zovo.plans(c);
    if (!pl.r.ok) return no(why(pl.r), usd);
    if (pl.plans.length === 0) return no("钥匙是对的，但 ZovoCard 现在没有在卖的 ChatGPT 套餐，过一会儿再试", usd);
    const cl = await zovo.cards(c);
    if (!cl.r.ok) return no(why(cl.r), usd);
    const cards = cl.cards.filter((x) => x.status === "ACTIVE").length;
    if (cards === 0) return no("钥匙是对的，但你的 ZovoCard 账户里还没有能用的卡：先在 ZovoCard 开一张，再点「测试连接」", usd);
    const plans = pl.plans.map((p) => ({ code: `${PREFIX}${p.key}`, name: p.name }));
    return { ok: true, note: `连上了：可用余额 $${usd}，能用的卡 ${cards} 张，能开通 ${plans.map((p) => p.name).join("、")}${bal.spendableMicros > 0 ? "" : "。余额是 0，充值到账后才能办单"}`, balanceUsd: usd, plans };
  }

  /**
   * A card that can take an order now: ACTIVE, not on another open order of ours, not refused in this run (`skip`), with uses left; the
   * fullest first. `busy` = there is none now, but one of ours comes free.
   */
  async function freeCard(ctx: Ctx, c: ZovoCreds, orderId: string, skip: number[]): Promise<{ r: ZovoResult; card: ZovoCard | null; busy: boolean }> {
    const cl = await zovo.cards(c);
    if (!cl.r.ok) return { r: cl.r, card: null, busy: false };
    const db = ctx.db<typeof schema>();
    const open = (await db.select().from(schema.gptAutoOrders).where(inArray(schema.gptAutoOrders.state, ["submitting", "submitted"]))) as Row[];
    const inUse = new Set(open.filter((o) => o.orderId !== orderId).map((o) => t.noteOf(o).card?.id));
    const active = cl.cards.filter((x) => x.status === "ACTIVE");
    const free = active.filter((x) => !inUse.has(x.id) && !skip.includes(x.id)).sort((a, b) => b.availableMicros - a.availableMicros);
    for (const card of free.slice(0, 20)) {
      // no answer about its uses: ZovoCard says no to the order itself if there are none
      if ((await zovo.usage(c, card.id)).remaining !== 0) return { r: cl.r, card, busy: false };
    }
    return { r: cl.r, card: null, busy: active.some((x) => inUse.has(x.id)) };
  }

  async function execute(ctx: Ctx, run: GptRun): Promise<StepResult> {
    const { step, order, inst, planType } = run;
    const id = order.id;
    const manual = (reason: string) => t.finish(ctx, id, "manual", { outcome: "manual", reason });
    const c = credsOf(ctx, inst);
    if (!c.apiKey) return manual("ZovoCard 钥匙还没填（后台「GPT 自动代充」第 1 步）");
    let row = (await t.rowOf(ctx, id))!;
    const maxIn = Math.max(1, Math.floor(await t.settingNum(ctx, "gpt_max_inflight")));
    if ((await t.inflightOn(ctx, TYPE)) >= maxIn) return t.queue(ctx, id, `处理中已满 ${maxIn} 单，排队`, true);

    const waited = () => (row.queuedAt == null ? 0 : now() - row.queuedAt);
    /** Nothing was bought: the order keeps its number and goes again in 5 minutes. The owner hears when that takes long. */
    const later = async (reason: string, detail = reason): Promise<StepResult> => {
      if (waited() > 30 * MIN) await t.gptAlert(ctx, "important", `waiting_${TYPE}`, "GPT 代充有单等了半小时以上（ZovoCard）", `订单 ${id}（${order.specName}）：${detail}。顾客已经付款，系统每 5 分钟再试一次；等不了就人工办理或退款。`, 6 * 60);
      return t.queue(ctx, id, reason, true);
    };
    /** An answer that isn't about this order: the line stops, or the order waits. null = it is about this order. */
    const notNow = async (r: ZovoResult, what: string): Promise<StepResult | null> => {
      const said = `${what}时 ZovoCard 返回 ${r.error ?? ""}。${why(r)}。`;
      switch (classifyZovo(r)) {
        case "auth": case "access":
          await t.pauseLine(ctx, TYPE, "auth", said);
          return t.queue(ctx, id, "ZovoCard 没让办，整条线已暂停", true);
        case "balance":
          await t.stateSet(ctx, BALANCE, { micros: (await zovo.balance(c)).spendableMicros ?? 0, at: now() });
          await t.pauseLine(ctx, TYPE, "merchant_balance", said);
          return t.queue(ctx, id, "ZovoCard 账户余额不够，等充值", true);
        case "paused":
          await t.pauseLine(ctx, TYPE, "orbit_paused", said);
          return t.queue(ctx, id, "ZovoCard 暂停接单", true);
        case "rate": case "blocked": case "unknown": case "ok": // "ok" = it said yes but the answer can't be read
          return later(`暂时连不上 ZovoCard（${what}：${r.error ?? "回答看不懂"}），稍后再试`, why(r));
        default:
          return null;
      }
    };
    /** ZovoCard has the order: from here it is only asked about (every minute). */
    const accepted = async (o: ZovoOrder): Promise<StepResult> => {
      if (o.last4) await t.mergeNote(ctx, id, { card: { id: o.cardId ?? t.noteOf((await t.rowOf(ctx, id))!).card?.id ?? 0, last4: o.last4 } });
      return t.finish(ctx, id, "submitted", { outcome: "pending", externalId: o.id, data: { attempt: row.attempt } }, { taskNo: o.id, submittedAt: row.submittedAt ?? now() });
    };
    const sessionDead = async (): Promise<StepResult> => {
      await t.patchRow(ctx, id, t.nextAttempt(row, null)); // the new session goes with a new number
      await t.sendGptMail(ctx, "gpt_session_invalid", { id, email: order.email, planName: order.specName, agentId: order.agentId });
      return t.finish(ctx, id, "session", { outcome: "manual", reason: "顾客的 ChatGPT session 已失效，等顾客在订单页重新提交", customerAction: "session" });
    };

    const credential = zovoCredential(run.session);
    if (!credential) return sessionDead();
    if (row.idemKey) {
      // it has a number, so it may have been sent before (a run that was cut off): look before sending it again
      const f = await zovo.findOrder(c, row.clientOrderNo);
      if (f.order) return accepted(f.order);
      if (!f.r.ok) return (await notNow(f.r, "核对原单")) ?? manual(`核对原单没成功，没有下单：${why(f.r)}`);
    }

    const maxCards = Math.max(1, Math.floor(await t.settingNum(ctx, "gpt_max_cards_per_order")));
    const refused: { id: number; last4: string; code: string }[] = [];
    let priceAgain = true;
    while (refused.length < maxCards) {
      // 1. the plan, as it is sold now
      const pl = await zovo.plans(c);
      if (!pl.r.ok) return (await notNow(pl.r, "查询套餐")) ?? manual(`查询套餐没成功，没有下单：${why(pl.r)}`);
      if (pl.plans.length === 0) {
        await t.pauseLine(ctx, TYPE, "orbit_paused", "ZovoCard 现在一个 ChatGPT 套餐都不卖。");
        return t.queue(ctx, id, "ZovoCard 暂停接单", true);
      }
      const plan = pl.plans.find((p) => p.key === planType.slice(PREFIX.length));
      if (!plan) return manual(`ZovoCard 现在不卖这个套餐（${planType.slice(PREFIX.length)}），没有下单。请人工办理，或在后台「GPT 自动代充」第 2 步换一个套餐`);

      // 2. a card
      const pick = await freeCard(ctx, c, id, refused.map((x) => x.id));
      if (!pick.r.ok) return (await notNow(pick.r, "查询卡")) ?? manual(`查询卡没成功，没有下单：${why(pick.r)}`);
      if (!pick.card) {
        if (refused.length) break;
        if (pick.busy) return later("卡都在用，等空出来再办");
        await t.pauseLine(ctx, TYPE, "no_card", `订单 ${id} 要付款，但账户里没有状态正常、还有次数的卡。`);
        return t.queue(ctx, id, "没有能用的卡，整条线已暂停", true);
      }
      const card = pick.card;

      // 3. the customer's account and today's price
      const pf = await zovo.preflight(c, credential);
      const looked = classifyZovo(pf.r);
      if (looked === "session") return sessionDead();
      if (looked === "account") return manual(accountNo(pf.r));
      if (looked !== "ok") return (await notNow(pf.r, "预检账号")) ?? manual(`预检账号没通过，没有下单：${why(pf.r)}`);
      if (!FREE_ACCOUNT.test(pf.currentPlan)) return manual(`这个 ChatGPT 账号现在是「${pf.currentPlan}」，已经有会员，没有下单。请和顾客商量：等到期再办，或者人工办理、退款`);
      const quote = pf.quote(plan.key);
      if (!pf.token || pf.quoteError || !quote) {
        const what = `ZovoCard 没给出这个账号的报价${pf.quoteError ? `（${pf.quoteError}）` : ""}`;
        return waited() > 30 * MIN ? manual(`${what}，等了半小时还是没有，没有下单，请人工办理`) : later(`${what}，稍后再试`);
      }
      const money = (minor: number) => `${quote.currency} ${(minor / 10 ** quote.exponent).toFixed(quote.exponent)}`;
      const most = plan.maxMinor ?? (plan.expectedMinor ? Math.round(plan.expectedMinor * 1.25) : null);
      if (most == null || plan.currency !== quote.currency) return manual(`ZovoCard 给这个账号的报价是 ${money(quote.amountMinor)}，没有同币种的参考价可以比，没有下单，请人工办理`);
      if (quote.amountMinor > most) return manual(`ZovoCard 给这个账号的报价是 ${money(quote.amountMinor)}，超过它自己的参考价（最多 ${money(most)}），没有下单，请人工办理`);

      // 4. the number is written down, then the order is sent once
      if (!row.idemKey) {
        await t.patchRow(ctx, id, { clientOrderNo: row.attempt === 1 ? id : `${id}-r${row.attempt}`, idemKey: `${step.idempotencyKey.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 70)}-a${row.attempt}`, planType });
        row = (await t.rowOf(ctx, id))!;
      }
      const account = t.maskEmail(pf.email);
      await t.mergeNote(ctx, id, { card: { id: card.id, last4: card.last4 }, key: keyMark(c.apiKey), ...(account ? { account } : {}) });
      const x = await zovo.createOrder(c, { cardId: card.id, plan: plan.key, credential, preflightToken: pf.token, clientRequestId: row.clientOrderNo, pricingVersion: pl.version, idem: row.idemKey });
      await t.audit(ctx, "system", "gpt_auto.submit", id, { platform: TYPE, plan: plan.key, card: card.last4, quote: money(quote.amountMinor), attempt: row.attempt, result: x.kind, error: x.r.error ?? "" }, { operatorType: "system" });
      if (x.order) return accepted(x.order);
      if (x.kind === "session") return sessionDead();
      if (x.kind === "account") return manual(accountNo(x.r));
      if (x.kind === "card") { refused.push({ id: card.id, last4: card.last4, code: (x.r.errorCode ?? "").toUpperCase() }); continue; }
      if (x.kind === "price") {
        if (priceAgain) { priceAgain = false; continue; } // the price moved in between: once more, with a new quote
        return manual("ZovoCard 说报价要重新确认，重新问了一次还是不行，没有下单，请人工办理");
      }
      const clearNo = x.kind !== "ok" && x.kind !== "unknown";
      const stop = clearNo ? await notNow(x.r, "提交订单") : null;
      if (stop) return stop;

      // 5. refused in other words, or no clear answer: is there an order with our number?
      const f = await zovo.findOrder(c, row.clientOrderNo);
      if (f.order) return accepted(f.order);
      if (clearNo && f.r.ok) return manual(`ZovoCard 没有接这一单：${why(x.r)}`);
      const said = x.r.error ?? "没有订单号";
      const detail = `提交时 ${said}。用的卡尾号 ${card.last4 || "????"}，ZovoCard 那边的商户订单号是 ${row.clientOrderNo}。可能已经扣款，系统不会再提交。请在订单详情点「查询原单」，或到 ZovoCard 的直充订单里核对。`;
      await t.upsertAnomaly(ctx, { kind: "gpt_submit_unknown", orderId: id, instanceKey: inst.key, title: `GPT 代充提交结果不明 ${id}`, detail, pinned: true, escalated: true });
      await t.gptAlert(ctx, "urgent", `submit_unknown_${id}`, `GPT 代充提交结果不明 ${id}`, detail);
      return t.finish(ctx, id, "unknown", { outcome: "unknown", error: `提交没有明确结果（${said}），ZovoCard 可能已经收到`, data: { attempt: row.attempt } }, { submittedAt: now() });
    }

    if (refused.some((x) => CARD_BUSY.has(x.code))) return later("卡都在用，等空出来再办", `ZovoCard 说卡正在用（${refused.map((x) => `尾号 ${x.last4 || "????"} ${x.code}`).join("、")}）`);
    return manual(`这几张卡都付不了这一单（${refused.map((x) => `尾号 ${x.last4 || "????"}：${x.code}`).join("、")}），没有下单。在 ZovoCard 开一张新卡，再点「重新办理」`);
  }

  /** 3 orders in a row not done within an hour: stop before more customers pay. Counted from zero after 「恢复」. */
  async function book(ctx: Ctx, orderId: string, ok: boolean): Promise<void> {
    type End = { orderId: string; ok: boolean; at: number };
    const list = ((await t.stateGet<{ list?: End[] }>(ctx, RESULTS))?.list ?? []).filter((x) => x.orderId !== orderId);
    list.push({ orderId, ok, at: now() });
    const last = list.slice(-3);
    const stop = last.length === 3 && last.every((x) => !x.ok && now() - x.at < 60 * MIN);
    await t.stateSet(ctx, RESULTS, { list: stop ? [] : list.slice(-10) });
    if (stop) await t.pauseLine(ctx, TYPE, "declines", `连着 3 单没办成：${last.map((x) => x.orderId).join("、")}。`);
  }

  /** How did it go? By ZovoCard's order id, or by our own number after an unclear submit. Buys nothing. */
  async function query(ctx: Ctx, step: Step, order: Order, inst: Instance): Promise<StepResult | null> {
    const row = await t.rowOf(ctx, order.id);
    const c = credsOf(ctx, inst);
    let ref = step.externalId || row?.taskNo || "";
    if (!c.apiKey || (!ref && !row?.clientOrderNo)) return null;
    const unclear = step.status === "结果未知";
    const noAnswer = async (r: ZovoResult): Promise<StepResult> => {
      if (["auth", "access"].includes(classifyZovo(r))) await t.pauseLine(ctx, TYPE, "auth", `查单时 ZovoCard 返回 ${r.error ?? ""}。${why(r)}。`);
      return unclear ? { outcome: "unknown", error: `查询没成功：${why(r)}` } : { outcome: "pending", externalId: ref, note: `查询没成功：${r.error ?? ""}` };
    };
    const old = now() - (row?.submittedAt ?? order.paidAt ?? now()) > 10 * MIN;
    if (!ref) {
      const f = await zovo.findOrder(c, row!.clientOrderNo);
      if (!f.r.ok) return noAnswer(f.r);
      if (!f.order) {
        // the whole list, read with the key that sent it, long after: it never arrived. 「重新办理」 is open to the owner now.
        if (old && f.complete && t.noteOf(row!).key === keyMark(c.apiKey)) {
          await t.patchRow(ctx, order.id, { state: "failed", result: "failed" });
          return { outcome: "failed", error: "ZovoCard 的直充订单里没有这一单：当时没有收到，没有扣款，可以点「重新办理」" };
        }
        return { outcome: "unknown", error: old ? "在 ZovoCard 的直充订单里没找到这一单（换过钥匙，或者订单太多没翻完），请到 ZovoCard 后台按商户订单号核对" : "ZovoCard 还没有这一单的记录，过 10 分钟再查一次" };
      }
      ref = f.order.id;
    }
    const x = await zovo.getOrder(c, ref);
    const o = x.order;
    if (!o) {
      if (x.kind !== "not_found") return noAnswer(x.r);
      if (!old && !unclear) return { outcome: "pending", externalId: ref };
      if (row) await t.patchRow(ctx, order.id, { state: "unknown" });
      return { outcome: "unknown", externalId: ref, error: `ZovoCard 说没有这一单（编号 ${ref}）。换过钥匙的话，要用原来那把才查得到；请到 ZovoCard 的直充订单里核对` };
    }
    if (row) {
      if (row.taskNo !== o.id) await t.patchRow(ctx, order.id, { taskNo: o.id });
      const card = t.noteOf(row).card;
      if (o.last4 && o.last4 !== card?.last4) await t.mergeNote(ctx, order.id, { card: { id: o.cardId ?? card?.id ?? 0, last4: o.last4 } }); // it may move to another card of the owner's by itself
    }
    if (o.status === "completed") {
      const renewal = o.renewalStatus === "success" ? "success" : (await zovo.cancelRenewal(c, o.id)).renewalStatus || o.renewalStatus;
      if (row) await t.patchRow(ctx, order.id, { state: "success", result: "succeeded", subscriptionCancelled: renewal === "success" ? "true" : "null", feeStatus: o.feeStatus, captchaId: "" });
      await book(ctx, order.id, true);
      if (renewal !== "success") {
        await t.upsertAnomaly(ctx, { kind: "gpt_renewal_check", orderId: order.id, title: `GPT 代充成功但不确定有没有取消自动续费 ${order.id}`, detail: `ZovoCard 返回 renewal_status=${renewal || "空"}（订单编号 ${o.id}）。没取消的话，下个月会再从你的卡扣一次。请到 ZovoCard 的直充订单里看这一单，或请顾客在 ChatGPT 里关掉自动续费。`, pinned: true, escalated: false });
        await t.gptAlert(ctx, "important", `renewal_${order.id}`, "GPT 代充成功但不确定有没有取消自动续费", `订单 ${order.id}（${order.specName}）。请到后台待办核对。`);
      }
      return { outcome: "success", externalId: o.id, data: { status: o.status }, credential: t.delivered };
    }
    const ended = ENDED[o.status];
    if (ended) {
      const code = x.event?.code || o.stage || o.status;
      const message = o.message || x.event?.message || "";
      if (row) {
        await t.patchRow(ctx, order.id, { state: "failed", result: "failed", feeStatus: o.feeStatus, captchaId: "" });
        await t.mergeNote(ctx, order.id, { fail: { code, message, at: now() } });
      }
      await book(ctx, order.id, false);
      return { outcome: "failed", error: `ZovoCard 没办成（${ended}）：${[code, message].filter(Boolean).join(" ")}`, data: { status: o.status } };
    }
    if (row?.state === "unknown") await t.patchRow(ctx, order.id, { state: "submitted", taskNo: o.id, submittedAt: row.submittedAt ?? now() });
    return { outcome: "pending", externalId: o.id, data: { status: o.status } };
  }

  /** Every 5 minutes while the line is stopped. A wrong key and 3 failures in a row need the owner (「恢复」). */
  async function resume(ctx: Ctx, inst: Instance, p: Pause): Promise<boolean> {
    const c = credsOf(ctx, inst);
    if (p.reason === "merchant_balance") {
      const micros = (await zovo.balance(c)).spendableMicros;
      const was = (await t.stateGet<{ micros: number }>(ctx, BALANCE))?.micros ?? 0;
      return micros != null && micros > was && t.resumeLine(ctx, TYPE, "system", `可用余额到了 $${microsToUsd(micros)}，排队的单按先来先办继续。`);
    }
    if (p.reason === "no_card") {
      return !!(await freeCard(ctx, c, "", [])).card && t.resumeLine(ctx, TYPE, "system", "ZovoCard 账户里有能用的卡了，排队的单按先来先办继续。");
    }
    if (p.reason === "orbit_paused") {
      if (now() - p.since < 30 * MIN || classifyZovo(await zovo.mayOrder(c)) === "paused") return false;
      return (await zovo.plans(c)).plans.length > 0 && t.resumeLine(ctx, TYPE, "system", "ZovoCard 又有套餐在卖了，排队的单按先来先办继续。");
    }
    return false;
  }

  return {
    isPlanCode: (code) => /^zovo-[a-z0-9_]{1,40}$/.test(code),
    check,
    execute,
    query,
    captcha: async () => ({ ok: false, reason: "not_waiting: 这一单不需要验证，系统会继续办理", url: "", captchaId: "", expiresAt: "" }), // ZovoCard has none for an API order
    resume,
    pauseWords: {
      auth: { label: "ZovoCard 没让办（钥匙、IP 白名单或 GPT 直充权限）", todo: "已付款的单在排队。处理好以后，在后台「GPT 自动代充」点「恢复」。" },
      declines: { label: "ZovoCard 1 小时内连着 3 单没办成", todo: "已付款的单在排队。请到 ZovoCard 的直充订单里看原因，处理好以后，在后台「GPT 自动代充」点「恢复」。" },
      no_card: { label: "ZovoCard 账户里没有能用的卡", todo: "已付款的单在排队。请到 ZovoCard 开一张新卡；系统每 5 分钟看一次，有卡了自动继续。" },
      orbit_paused: { label: "ZovoCard 暂停接单", todo: "ZovoCard 恢复接单后自动继续。", everyMin: 6 * 60 },
    },
  };
}
