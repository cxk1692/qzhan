// Stripe 不收的商品不走 Stripe. What stripe.com/restricted-businesses (2026-09-22 版, read 2026-11-27)
// prohibits or wants approved first, matched on a product's category, brand and name. A product that matches never offers the shop's
// Stripe: the storefront does not list it (resolveSpecOptions), an order cannot be made with it, and createGatewayPayment refuses a cart
// that holds one. Unsure = blocked; the owner asks for a 人工复核 and the 总控台 passes the product (signed state `stripeOk`).
import { sq } from "./db";
import { currentPlan } from "./plan";
import type { Ctx } from "../space-sdk";

const GAME_RE = /游戏|点卡|手游|网游|steam|王者|原神|pubg|吃鸡|xbox|playstation|psn|任天堂|switch/i;
export const STRIPE_RISK_RULES: { why: string; re: RegExp }[] = [
  { why: "转卖 AI 会员、账号或代充（Stripe 禁止：未经授权转卖品牌服务）", re: /chat\s*gpt|\bgpt|openai|claude|anthropic|gemini|midjourney|copilot|cursor|grok|perplexity|poe\b|代充|成品号|共享号|ai\s*会员/i },
  { why: "游戏币、游戏道具（Stripe 要先审批）", re: GAME_RE },
  { why: "礼品卡、充值卡、储值（Stripe 要先审批）", re: /礼品卡|gift\s*card|充值卡|储值|兑换码|itunes|google\s*play|apple\s*(id|礼品)/i },
  { why: "预付卡、虚拟卡（Stripe 要先审批）", re: /虚拟卡|信用卡|开卡|预付卡|visa|master\s*card|万事达/i },
  { why: "刷粉、刷赞、刷量（Stripe 禁止：卖流量和互动）", re: /粉丝|点赞|刷量|刷单|涨粉|播放量|followers|likes/i },
  { why: "软件激活码（没有授权的，Stripe 禁止）", re: /激活码|序列号|cd-?key|windows\s*激活|office\s*激活/i },
];

type SpecText = { id: number; spec: string; brand: string; cat: string };
const SPEC_SQL = `SELECT s.id id, s.name spec, COALESCE(b.name, '') brand, COALESCE(c.name, '') cat FROM specs s LEFT JOIN brands b ON b.id = s.brand_id
  LEFT JOIN categories c ON c.id = b.category_id`;

/** the products the 总控台 passed after a 人工复核 (they may use Stripe although a rule matched) */
export const stripeOkIds = (ctx: Ctx) => new Set(currentPlan(ctx).state?.stripeOk ?? []);

function why(r: SpecText, ok: Set<number>): string {
  if (ok.has(r.id)) return "";
  const text = `${r.cat} ${r.brand} ${r.spec}`;
  return STRIPE_RISK_RULES.filter((x) => x.re.test(text)).map((x) => x.why).join("；");
}

/** why this product may not be paid with Stripe ("" = it may) */
export function stripeBlockedWhy(ctx: Ctx, specId: number): string {
  const r = sq(ctx).query(`${SPEC_SQL} WHERE s.id = ?`).get(specId) as SpecText | null;
  return r ? why(r, stripeOkIds(ctx)) : "";
}

/** the products on sale that Stripe is kept off, for the 收款 card */
export function stripeBlockedList(ctx: Ctx): { total: number; items: { id: number; name: string; why: string }[] } {
  const ok = stripeOkIds(ctx);
  const rows = sq(ctx).query(`${SPEC_SQL} WHERE s.is_sellable = 1 ORDER BY s.id`).all() as SpecText[];
  const items: { id: number; name: string; why: string }[] = [];
  for (const r of rows) {
    const w = why(r, ok);
    if (w) items.push({ id: r.id, name: r.brand && !r.spec.includes(r.brand) ? `${r.brand} · ${r.spec}` : r.spec, why: w });
  }
  return { total: items.length, items: items.slice(0, 12) };
}
