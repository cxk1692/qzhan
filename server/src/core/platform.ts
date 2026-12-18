// 合规 (B 端清单第 6 步, 2026-10-31): what the platform enforces in a hosted shop, whatever its plan.
//   - 禁售清单 (可接受使用政策): the owner accepts the current version before changing anything; a new version
//     asks again. Recorded with version, time and who (job_state + audit).
//   - 下架 (takedown): product ids in the signed state are kept off the shelf; the owner cannot list them again.
//   - 商品巡检: a product whose name or description has a word from the platform's list (signed state, kept by the
//     总控台, only for the illegal categories of the list) is taken off the shelf and waits for the platform's review;
//     an id the 总控台 approved (signed state) passes.
// aiqq.io (not hosted) has none of this. 单店版 (the owner's own server, isSelfHosted) has no platform: no 禁售清单 to accept, no
// takedowns, and the word list is the owner's own (「风控 › 禁售词」, core/plan.ts selfBlockedWords); a product that hits it is kept off
// the shelf until the owner changes the product or the list.
import type { Ctx } from "../space-sdk";
import { ACTION_CATEGORIES } from "./action_categories";
import { auditRow, now, sq } from "./db";
import { isHostedShop, isSelfHosted } from "./hosted";
import { stateGet, stateSet } from "./job_state";
import { currentPlan, onPlanApplied } from "./plan";

export const AUP_VERSION = "v0.4";
export const AUP_TEXT = `您是店铺的经营者和受益人，您卖什么、怎么卖由您自己决定并负责。使用 Q站 开设的店铺，不得出售、提供或协助以下明确违法的东西。违反任何一条，平台可以立即下架、暂停或终止店铺，并依法向有关部门报告。

一、违法犯罪
1. 毒品、易制毒化学品、管制药品。
2. 枪支、弹药、管制刀具、爆炸物及其配件或制作方法。
3. 假币，伪造或变造的证件、公章、票据、证书。
4. 赌博、博彩，以及赌博网站的充值或合作伙伴。
5. 色情、淫秽内容。
6. 诈骗所用的工具、话术、教程、素材和「引流」服务。
7. 洗钱、跑分、代收代付，以及任何帮助他人转移资金的服务。

二、账户和个人信息
8. 盗取、破解、撞库得来的账号；经过实名认证的互联网账号，或含有他人个人信息、隐私的账号。境外不记名、不含他人隐私的账号不在此列。
9. 电话卡、物联网卡、银行账户、支付账户的买卖、出租、出借，以及为他人提供实名核验帮助。
10. 接码、代收短信验证码。
11. 身份证件信息、人脸照片和视频、公民个人信息、各类数据库和「社工库」。

三、网络安全
12. 黑客工具、木马、病毒、远控程序，以及其他专门用于违法犯罪的软件和工具。
13. 攻击服务（DDoS、压力测试平台、撞库、刷接口）。

四、金融和支付
14. 发行或撮合交易虚拟货币、代币发行融资。
15. 非法外汇买卖、信用卡套现、非法放贷。
16. 未经许可的支付、结算、代付服务。

五、其他
17. 未经批准的跨境网络接入服务（VPN、网络中转、「机场」等）。
18. 帮助他人逃避监管或规避调查的服务。
19. 危害国家安全、煽动分裂、宣扬恐怖主义和极端主义、邪教的内容。
20. 侵犯他人商标、著作权、专利的商品，包括假冒商品、盗版软件和盗版内容。
21. 涉及未成年人的不当内容。
22. 以拉人头为主的多层级分销（三级及以上）。

虚拟卡开卡和卡片充值功能本服务不提供，您的店铺不能开通。

AI 模型的反代接口（Claude 等），以及破甲、破限的工具、教程和服务，不能在店铺里出售。平台提供的 AI 客服只用来回答您店铺的顾客，不得当作通用 AI 接口使用或转售，不得试图绕过它的限制或获取它的钥匙。违反的，平台可以停用 AI 客服、下架商品或暂停店铺。

您还须做到：接到政府部门、支付机构或上游对您店铺的调查或投诉时，24 小时内告诉平台；您的员工、合作伙伴和批发商的行为视为您的行为。

平台怎么执行：新建或修改商品时，商品名和描述会过关键词检查，命中的商品不会上架，进入人工审核；每家店铺页脚有「举报」入口，平台在 24 小时内处理；按严重程度要求整改、下架商品、暂停店铺、终止服务并报告有关部门；商品上下架、改价、收款和上游设置的修改记录至少保留 180 天。`;

/** v0.4: what an owner who accepted an earlier version is told has changed */
export const AUP_CHANGED = "这一版加了一段（虚拟卡那句后面）：不能卖 AI 反代和破甲，平台的 AI 客服不能当通用 AI 用。第 17 条改了一个写错的词。其它没有变。";

const AUP_KEY = "aup_accepted";
const REVIEW_KEY = "platform_review";
export type AupState = { version: string; at: number; by: string };
export type ReviewItem = { specId: number; name: string; words: string[]; at: number };

function json<T>(ctx: Ctx, key: string, fallback: T): T {
  try {
    const raw = stateGet(ctx, key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function aupState(ctx: Ctx): AupState | null {
  return json<AupState | null>(ctx, AUP_KEY, null);
}
export function acceptAup(ctx: Ctx, by: string): AupState {
  const st: AupState = { version: AUP_VERSION, at: now(), by };
  stateSet(ctx, AUP_KEY, JSON.stringify(st));
  auditRow(ctx, "owner", "platform.aup_accepted", "aup", st, { operatorType: "owner" });
  return st;
}
const WRITES = new Set(["admin_write", "owner_only", "admin_payout"]);
/** open before the acceptance: the acceptance itself, the plan state, and what opening a shop does (shopctl provision:
 *  taking over the factory owner key, the jobs key, the shared Turnstile keys) */
const AUP_OPEN = new Set(["adminAcceptAup", "adminPlanStatus", "adminApplyPlanState", "adminClaimOwnerKey", "adminCreateKey", "adminSetTurnstileKeys"]);
/** A hosted shop's owner changes nothing before accepting the current 禁售清单 (reads stay open). */
export function aupRefusal(ctx: Ctx, action: string): string {
  if (!isHostedShop() || isSelfHosted() || AUP_OPEN.has(action)) return "";
  if (!WRITES.has(ACTION_CATEGORIES[action] ?? "admin_write")) return "";
  return aupState(ctx)?.version === AUP_VERSION ? "" : `aup_required: 请先阅读并同意《可接受使用政策（禁售清单）》${AUP_VERSION}（后台顶部）`;
}

export function reviewList(ctx: Ctx): ReviewItem[] {
  return json<ReviewItem[]>(ctx, REVIEW_KEY, []);
}
/** The words of the platform's list that a product's text contains (case and width-insensitive, spaces ignored). */
export function blockedWordsIn(text: string, words: string[]): string[] {
  const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const t = norm(text);
  return [...new Set(words.map((w) => w.trim()).filter(Boolean).filter((w) => t.includes(norm(w))))];
}
/**
 * 店铺简介: the owner's own public line goes through the same word list as product names. Refused when saved;
 * a word the 总控台 adds later keeps it off the page (getStorefront) until the owner changes it.
 */
export function shopIntroRefusal(ctx: Ctx, text: string): string {
  if (!isHostedShop() || !text.trim()) return "";
  const hit = blockedWordsIn(text, currentPlan(ctx).state?.blockedWords ?? []);
  if (!hit.length) return "";
  return isSelfHosted() ? `店铺简介里有你在「风控 › 禁售词」里设的词（${hit.join("、")}），改一下简介，或者去那里把这个词删掉` : `店铺简介里有平台禁售清单里的词（${hit.join("、")}），请改一下`;
}
/**
 * Keep the platform's rules on the shelf: taken-down products and products that hit the word list (not approved by
 * the platform) are made unsellable. Run when a new state arrives and after every admin change in a hosted shop.
 */
type SpecText = { id: number; name: string; description: string | null; intro: string | null; brand: string | null; brand_desc: string | null };
const specText = (sp: SpecText) => `${sp.brand ?? ""} ${sp.brand_desc ?? ""} ${sp.name} ${sp.description ?? ""} ${sp.intro ?? ""}`;

export function enforcePlatformRules(ctx: Ctx): { takenDown: number[]; held: number[] } {
  const out = { takenDown: [] as number[], held: [] as number[] };
  if (!isHostedShop()) return out;
  const s = currentPlan(ctx).state;
  const takedown = new Set(s?.takedown ?? []);
  const approved = new Set(s?.approved ?? []);
  const words = s?.blockedWords ?? [];
  const db = sq(ctx);
  // the product's own name and description count too: a 禁售词 in the product name holds every spec of it
  const specs = db.query("SELECT s.id, s.name, s.description, s.intro, b.name brand, b.description brand_desc FROM specs s LEFT JOIN brands b ON b.id = s.brand_id WHERE s.is_sellable = 1").all() as SpecText[];
  let review = reviewList(ctx).filter((r) => !approved.has(r.specId));
  // 单店版: the list is the owner's; a product that no longer hits it (the owner changed it or the list) leaves the list
  if (isSelfHosted()) {
    const still = (r: ReviewItem) => {
      const sp = db.query("SELECT s.id, s.name, s.description, s.intro, b.name brand, b.description brand_desc FROM specs s LEFT JOIN brands b ON b.id = s.brand_id WHERE s.id = ?").get(r.specId) as SpecText | null;
      return !!sp && blockedWordsIn(specText(sp), words).length > 0;
    };
    review = review.filter(still);
  }
  for (const sp of specs) {
    if (takedown.has(sp.id)) {
      db.query("UPDATE specs SET is_sellable = 0 WHERE id = ?").run(sp.id);
      out.takenDown.push(sp.id);
      auditRow(ctx, "system", "platform.spec_taken_down", `spec:${sp.id}`, { name: sp.name }, { operatorType: "system" });
      continue;
    }
    if (approved.has(sp.id) || !words.length) continue;
    const hit = blockedWordsIn(specText(sp), words);
    if (!hit.length) continue;
    db.query("UPDATE specs SET is_sellable = 0 WHERE id = ?").run(sp.id);
    out.held.push(sp.id);
    if (!review.some((r) => r.specId === sp.id)) review.push({ specId: sp.id, name: sp.name.slice(0, 80), words: hit, at: now() });
    auditRow(ctx, "system", "platform.spec_held_for_review", `spec:${sp.id}`, { name: sp.name, words: hit }, { operatorType: "system" });
  }
  stateSet(ctx, REVIEW_KEY, JSON.stringify(review.slice(-200)));
  return out;
}

onPlanApplied((ctx) => { enforcePlatformRules(ctx); });
