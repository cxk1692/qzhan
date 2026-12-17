// 店主之间批发: a small shop takes goods from a bigger one. The supplier makes a wholesaler account as before and sends
// its 供货码 (its address + the wholesale key). Here, the taking shop connects with that code, sees the supplier's goods, lists any of
// them with one click (copied name, pictures and words, no matching of specs) and sells them; each paid order buys one code from the
// supplier on the fly (plugins/adapters/qzhan_shop.ts). Every few minutes the prices, stock and balance are looked at again: what
// cannot be delivered goes off sale by itself and comes back when it can.
//
// No 二清: the platform never holds or moves money. The prepaid balance is a number in the supplier's shop, paid to the supplier's own
// address (or settled privately and entered by the supplier). The 总控台 only says whether an address is a Q站 shop.
import { asc, eq } from "drizzle-orm";
import { audit, checkScope, sendOwnerMail } from "../actions";
import { AI_OPERATOR_KEY_TYPE } from "../ai_operator";
import { siteBase, siteName } from "../core/brand";
import { now, settingRaw, sq } from "../core/db";
import { isHostedShop } from "../core/hosted";
import { stateGet, stateSet } from "../core/job_state";
import { enforcePlatformRules } from "../core/platform";
import { instanceCreds } from "../plugins/registry";
import { sealSecret } from "../plugins/secrets";
import { QZHAN_SHOP_TYPE, upstreamCall, upstreamReason } from "../plugins/adapters/qzhan_shop";
import { saveUpload } from "./restored_admin";
import * as schema from "../schema";
import { defineAction, z, type Ctx } from "../space-sdk";

const CODE_PREFIX = "QZS1-";
/** 供货码 (actions.ts supplyCodeFor makes it): what a supplier sends to the shop it supplies: its address and the wholesale key, in one string */
export function readSupplyCode(code: string): { domain: string; key: string } | null {
  const c = code.trim();
  if (!c.startsWith(CODE_PREFIX)) return null;
  try {
    const o = JSON.parse(Buffer.from(c.slice(CODE_PREFIX.length), "base64url").toString("utf8")) as { d?: unknown; k?: unknown };
    const domain = String(o.d ?? "").toLowerCase(), key = String(o.k ?? "");
    if (!/^[a-z0-9.-]{3,253}(:\d{1,5})?$/.test(domain) || key.length < 8 || key.length > 200) return null;
    return { domain, key };
  } catch { return null; }
}
/** Only a Q站 shop may be an upstream (this server never calls an address the owner typed): the 总控台 says what it is. */
async function resolveSupplier(domain: string): Promise<{ ok: true; url: string; name: string } | { ok: false; reason: string }> {
  const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
  const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
  if (!base) return { ok: false, reason: "no_control: 这家店连不上总控台" };
  try {
    const r = await fetch(`${base}/supply/resolve?domain=${encodeURIComponent(domain)}`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10_000) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; url?: string; name?: string; reason?: string };
    if (j.ok && j.url) return { ok: true, url: j.url, name: j.name ?? domain };
    return { ok: false, reason: j.reason || "not_a_shop: 这个供货码不是 Q站 的店铺" };
  } catch { return { ok: false, reason: "no_control: 暂时连不上总控台，请稍后再试" }; }
}

type Inst = typeof schema.apiInstances.$inferSelect;
const upstreams = async (ctx: Ctx): Promise<Inst[]> => (await ctx.db<typeof schema>().select().from(schema.apiInstances).where(eq(schema.apiInstances.type, QZHAN_SHOP_TYPE))).filter((i) => i.enabled === 1);
const keyOf = (inst: Inst) => { let cfg: Record<string, unknown> = {}; try { cfg = JSON.parse(inst.configJson || "{}") as Record<string, unknown>; } catch { cfg = {}; } return instanceCreds(cfg, inst.envRef).apiKey; };
type Recharge = { address: string; network: string; minRechargeUsdt: string; engineOn: boolean; chains: { chain: string; label: string }[] };
const NO_RECHARGE: Recharge = { address: "", network: "", minRechargeUsdt: "0", engineOn: false, chains: [] };
type Catalog = { ok: boolean; reason: string; shopName: string; balanceUsdt: string; minBalanceUsdt?: string; recharge: Recharge; products: CatalogItem[] };
/** 第 9 次核对 F: an AI 托管 key's 上架 price below the upstream's wholesale price (at the shop's USDT rate), or "" */
export function belowCostRefusal(items: { specId: number; priceYuan: number }[], byId: Map<number, Pick<CatalogItem, "brandName" | "specName" | "wholesalePriceUsdt">>, rate: number): string {
  for (const it of items) {
    const p = byId.get(it.specId);
    const cost = p ? Math.ceil(Number(p.wholesalePriceUsdt) * rate) : 0;
    if (p && cost > 0 && it.priceYuan < cost) return `ai_operator_forbidden: 「${p.brandName} ${p.specName}」定价 ¥${it.priceYuan}，低于进货价约 ¥${cost}（${p.wholesalePriceUsdt} U），低于进货价卖要店主来定`;
  }
  return "";
}
type CatalogItem = { specId: number; brandName: string; specName: string; description: string; intro: string; mustRead: string; mustReadAck: number; logoUrl: string; brandLogoUrl: string; brandCoverUrl: string; retailYuan: number; wholesalePriceUsdt: string; stock: number };
const catalogOf = async (inst: Inst): Promise<Catalog> => {
  const r = await upstreamCall(inst.baseUrl, "wholesalerGetCatalog", { wholesalerKey: keyOf(inst) }, 15_000);
  if (r.status === 0 || r.status >= 500) return { ok: false, reason: "连不上上游店铺", shopName: "", balanceUsdt: "0", recharge: NO_RECHARGE, products: [] };
  if (r.data.ok !== true) return { ok: false, reason: upstreamReason(String(r.data.reason ?? `HTTP ${r.status}`)), shopName: "", balanceUsdt: "0", recharge: NO_RECHARGE, products: [] };
  return r.data as unknown as Catalog;
};
const hostedOnly = () => (isHostedShop() ? "" : "not_hosted: 这个功能只在托管店里有");
const listed = (ctx: Ctx, key: string) => sq(ctx).query("SELECT u.*, s.name AS name, s.price_yuan AS price_yuan, s.is_sellable AS is_sellable FROM upstream_specs u JOIN specs s ON s.id = u.spec_id WHERE u.instance_key = ?").all(key) as { spec_id: number; upstream_spec_id: number; unit_usdt: string; stock: number; paused: number; pause_reason: string; name: string; price_yuan: number; is_sellable: number }[];
/** the picture of a supplier's product, kept here (customers must not be sent to the supplier's address); no picture is fine */
async function copyPicture(baseUrl: string, path: string, label: string): Promise<string> {
  if (!path || !path.startsWith("/")) return "";
  try {
    const r = await fetch(`${baseUrl.replace(/\/+$/, "")}${path}`, { signal: AbortSignal.timeout(10_000) });
    const type = (r.headers.get("content-type") ?? "").split(";")[0]!.trim();
    const ext = ({ "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" } as Record<string, string>)[type];
    if (!r.ok || !ext) return "";
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 3_000_000) return "";
    return await saveUpload("logos", `up-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`, buf);
  } catch { return ""; }
}
/** 上游卖不了的自动下架：why, or "" when it can be sold */
function blockedWhy(item: CatalogItem | undefined, balance: number, minBalance: number): string {
  if (!item) return "上游已经不卖这个商品了";
  if (item.stock <= 0) return "上游没货了";
  // the supplier's shop takes no order at or under its minimum balance (5 U by default)
  if (balance <= minBalance || balance < Number(item.wholesalePriceUsdt)) return "在上游的余额不够买一张";
  return "";
}

/** jobs: every 5 minutes. Takes off sale what cannot be delivered, puts back what it took off, mails the owner what changed. */
export async function syncUpstreams(ctx: Ctx): Promise<{ status: "ok" | "noop" | "error"; summary: string }> {
  if (!isHostedShop()) return { status: "noop", summary: "不是托管店" };
  const list = await upstreams(ctx);
  if (!list.length) return { status: "noop", summary: "没有接上游" };
  const db = sq(ctx);
  const say: string[] = [];
  let offCount = 0, backCount = 0;
  for (const inst of list) {
    const rows = listed(ctx, inst.key);
    const cat = await catalogOf(inst);
    const missedKey = `upstream_missed:${inst.key}`;
    if (!cat.ok) {
      // no answer a few times in a row (15 minutes): off sale, or customers pay for what cannot be delivered
      const missed = (Number(stateGet(ctx, missedKey, "0")) || 0) + 1;
      stateSet(ctx, missedKey, String(missed));
      if (missed >= 3) for (const r of rows) if (r.is_sellable === 1) {
        db.query("UPDATE specs SET is_sellable = 0 WHERE id = ?").run(r.spec_id);
        db.query("UPDATE upstream_specs SET paused = 1, pause_reason = ?, updated_at = ? WHERE spec_id = ?").run(`上游：${cat.reason}`, now(), r.spec_id);
        say.push(`「${r.name}」下架了：${cat.reason}`);
        offCount++;
      }
      continue;
    }
    stateSet(ctx, missedKey, "0");
    const byId = new Map(cat.products.map((p) => [p.specId, p]));
    const balance = Number(cat.balanceUsdt) || 0;
    let cheapest = Infinity;
    for (const r of rows) {
      const item = byId.get(r.upstream_spec_id);
      const why = blockedWhy(item, balance, Number(cat.minBalanceUsdt) || 0);
      if (item) cheapest = Math.min(cheapest, Number(item.wholesalePriceUsdt));
      // a price that went up is told once (the owner's own price may need to follow)
      if (item && r.unit_usdt && Number(item.wholesalePriceUsdt) > Number(r.unit_usdt)) say.push(`「${r.name}」上游批发价从 ${r.unit_usdt} U 涨到 ${item.wholesalePriceUsdt} U，看看你的售价要不要调`);
      db.query("UPDATE upstream_specs SET unit_usdt = ?, stock = ?, updated_at = ? WHERE spec_id = ?").run(item?.wholesalePriceUsdt ?? r.unit_usdt, item?.stock ?? 0, now(), r.spec_id);
      if (why && r.is_sellable === 1) {
        db.query("UPDATE specs SET is_sellable = 0 WHERE id = ?").run(r.spec_id);
        db.query("UPDATE upstream_specs SET paused = 1, pause_reason = ? WHERE spec_id = ?").run(why, r.spec_id);
        say.push(`「${r.name}」下架了：${why}`);
        offCount++;
      } else if (!why && r.paused === 1) {
        // only what this job took off; a product the owner took off stays off
        if (r.is_sellable === 0) { db.query("UPDATE specs SET is_sellable = 1 WHERE id = ?").run(r.spec_id); say.push(`「${r.name}」又上架了`); backCount++; }
        db.query("UPDATE upstream_specs SET paused = 0, pause_reason = '' WHERE spec_id = ?").run(r.spec_id);
      }
    }
    // the balance running out: at most once a day per upstream
    if (rows.length && cheapest !== Infinity && balance < (Number(cat.minBalanceUsdt) || 0) + cheapest * 5) {
      const day = new Date(now()).toISOString().slice(0, 10), k = `upstream_low:${inst.key}`;
      if (stateGet(ctx, k, "") !== day) { stateSet(ctx, k, day); say.push(`你在「${cat.shopName}」的余额只剩 ${cat.balanceUsdt} U，快不够了。到后台「进货 › 拿货」充值`); }
    }
  }
  if (say.length) {
    await sendOwnerMail(ctx, "upstream_changed", "", { subject: "【AI基地】拿货提醒", preheader: say[0]!, chip: "拿货", title: "上游的货有变化", intro: say.join("\n") }).catch(() => undefined);
    ctx.invalidateQueries?.();
  }
  return { status: "ok", summary: `${list.length} 个上游，下架 ${offCount}，恢复 ${backCount}` };
}

export const ShopSupplyActions = {
  /** 拿货: paste the 供货码 the supplier sent */
  adminUpstreamConnect: defineAction({
    request: z.object({ apiKey: z.string().optional(), code: z.string().min(8).max(1000) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), instanceKey: z.string(), shopName: z.string() }),
    async handler(ctx, args) {
      const fail = (reason: string) => ({ ok: false, reason, instanceKey: "", shopName: "" });
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminUpstreamConnect");
      if (!auth.ok) return fail(auth.reason);
      if (hostedOnly()) return fail(hostedOnly());
      const c = readSupplyCode(args.code);
      if (!c) return fail("bad_code: 供货码不对，请让对方重新发一次");
      const own = siteBase().replace(/^https?:\/\//, "").toLowerCase();
      if (c.domain === own || c.domain === `www.${own}`) return fail("own_shop: 这是你自己店的供货码");
      const where = await resolveSupplier(c.domain);
      if (!where.ok) return fail(where.reason);
      const answer = await upstreamCall(where.url, "wholesalerGetCatalog", { wholesalerKey: c.key }, 15_000);
      if (answer.data.ok !== true) return fail(`bad_code: ${upstreamReason(String(answer.data.reason ?? "连不上上游店铺"))}`);
      const shopName = String(answer.data.shopName || where.name);
      // one 供货码, one shop: the supplier's shop keeps the first that connects
      const bind = await upstreamCall(where.url, "wholesalerBindShop", { wholesalerKey: c.key, shop: (process.env.SA_SHOP_ID ?? "").trim() || own, shopName: siteName(ctx) }, 15_000);
      if (bind.data.ok !== true) return fail(String(bind.data.reason ?? "bad_code: 连不上上游店铺"));
      const db = ctx.db<typeof schema>();
      const all = await db.select().from(schema.apiInstances);
      const same = all.find((i) => i.type === QZHAN_SHOP_TYPE && i.baseUrl === where.url);
      const configJson = JSON.stringify({ api_key_enc: sealSecret(c.key) });
      let key = same?.key ?? "";
      if (same) {
        await db.update(schema.apiInstances).set({ configJson, enabled: 1, mode: "live", status: "active" }).where(eq(schema.apiInstances.id, same.id));
      } else {
        key = `up-${c.domain.replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;
        let name = `上游 ${shopName}`.slice(0, 60);
        if (all.some((i) => i.name === name)) name = `${name} ${all.length}`;
        await db.insert(schema.apiInstances).values({ key, name, type: QZHAN_SHOP_TYPE, enabled: 1, mode: "live", baseUrl: where.url, authType: "none", envRef: "", configJson, capabilitiesJson: "{}", timeoutSec: 20, retryCount: 0, notes: "拿货页接入的上游店铺", status: "active" });
      }
      // how its goods are delivered: one 发货方式 per upstream
      const methods = await db.select().from(schema.fulfillmentMethods).where(eq(schema.fulfillmentMethods.boundInstanceKey, key));
      if (!methods.length) await db.insert(schema.fulfillmentMethods).values({ name: "自动发货", description: "付款后自动发到邮箱", boundInstanceKey: key, requiredFieldsJson: "[]", requiredCapability: "", isActive: 1, sortOrder: 90 });
      await audit(ctx, auth.caller.operatorType, "upstream.connected", `instance:${key}`, { domain: c.domain, shopName, renewed: !!same }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: same ? "renewed" : "connected", instanceKey: key, shopName };
    },
  }),
  /** the upstreams, each with this shop's balance there and how to top it up */
  adminUpstreamList: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), upstreams: z.array(z.object({ key: z.string(), name: z.string(), reachable: z.boolean(), problem: z.string(), balanceUsdt: z.string(), recharge: z.object({ address: z.string(), network: z.string(), minRechargeUsdt: z.string(), engineOn: z.boolean(), chains: z.array(z.object({ chain: z.string(), label: z.string() })) }), listed: z.number(), paused: z.number() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminUpstreamList");
      if (!auth.ok) return { ok: false, reason: auth.reason, upstreams: [] };
      const out = [];
      for (const inst of await upstreams(ctx)) {
        const c = await catalogOf(inst);
        const rows = listed(ctx, inst.key);
        out.push({ key: inst.key, name: inst.name, reachable: c.ok, problem: c.ok ? "" : c.reason, balanceUsdt: c.balanceUsdt, recharge: c.recharge, listed: rows.length, paused: rows.filter((r) => r.paused === 1).length });
      }
      return { ok: true, reason: "ok", upstreams: out };
    },
  }),
  /** what an upstream sells to this shop, and which of it is already listed here */
  adminUpstreamCatalog: defineAction({
    request: z.object({ apiKey: z.string().optional(), instanceKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), products: z.array(z.object({ specId: z.number(), brandName: z.string(), specName: z.string(), retailYuan: z.number(), wholesalePriceUsdt: z.string(), stockLevel: z.string(), listedSpecId: z.number(), listedName: z.string(), listedPriceYuan: z.number(), onSale: z.boolean(), pauseReason: z.string() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminUpstreamCatalog");
      if (!auth.ok) return { ok: false, reason: auth.reason, products: [] };
      const inst = (await upstreams(ctx)).find((i) => i.key === args.instanceKey);
      if (!inst) return { ok: false, reason: "not_found: 没有这个上游", products: [] };
      const c = await catalogOf(inst);
      if (!c.ok) return { ok: false, reason: c.reason, products: [] };
      const mine = new Map(listed(ctx, inst.key).map((r) => [r.upstream_spec_id, r]));
      return { ok: true, reason: "ok", products: c.products.map((p) => {
        const m = mine.get(p.specId);
        return { specId: p.specId, brandName: p.brandName, specName: p.specName, retailYuan: p.retailYuan, wholesalePriceUsdt: p.wholesalePriceUsdt, stockLevel: p.stock <= 0 ? "没货" : p.stock < 20 ? "少量" : "有货", listedSpecId: m?.spec_id ?? 0, listedName: m?.name ?? "", listedPriceYuan: m?.price_yuan ?? 0, onSale: m?.is_sellable === 1, pauseReason: m?.pause_reason ?? "" };
      }) };
    },
  }),
  /** 一键上架: the supplier's product becomes this shop's (name, words and pictures copied; the owner changes them and the price after) */
  adminUpstreamImport: defineAction({
    request: z.object({ apiKey: z.string().optional(), instanceKey: z.string(), items: z.array(z.object({ specId: z.number().int().positive(), priceYuan: z.number().int().min(1).max(1_000_000) })).min(1).max(100) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), created: z.number(), skipped: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminUpstreamImport");
      if (!auth.ok) return { ok: false, reason: auth.reason, created: 0, skipped: 0 };
      const inst = (await upstreams(ctx)).find((i) => i.key === args.instanceKey);
      if (!inst) return { ok: false, reason: "not_found: 没有这个上游", created: 0, skipped: 0 };
      const c = await catalogOf(inst);
      if (!c.ok) return { ok: false, reason: c.reason, created: 0, skipped: 0 };
      const db = ctx.db<typeof schema>();
      const method = (await db.select().from(schema.fulfillmentMethods).where(eq(schema.fulfillmentMethods.boundInstanceKey, inst.key)))[0];
      if (!method) return { ok: false, reason: "no_method: 请重新接入这个上游", created: 0, skipped: 0 };
      const pays = (await db.select().from(schema.paymentMethods).orderBy(asc(schema.paymentMethods.sortOrder))).filter((m) => m.isActive === 1);
      const byId = new Map(c.products.map((p) => [p.specId, p]));
      // 第 9 次核对 F: an AI 托管 key lists the goods at no less than they cost (the upstream's wholesale price at the shop's own USDT rate);
      // below that is the owner's call
      if (auth.caller.row.keyType === AI_OPERATOR_KEY_TYPE) {
        const why = belowCostRefusal(args.items, byId, Number(settingRaw(ctx, "global_usdt_rate", "7")) || 7);
        if (why) return { ok: false, reason: why, created: 0, skipped: 0 };
      }
      const already = new Set(listed(ctx, inst.key).map((r) => r.upstream_spec_id));
      const cats = await db.select().from(schema.categories).orderBy(asc(schema.categories.sortOrder));
      let categoryId = cats.find((x) => x.isActive === 1)?.id ?? null;
      if (categoryId == null) categoryId = (await db.insert(schema.categories).values({ name: "全部商品", isActive: 1 }).returning({ id: schema.categories.id }))[0]?.id ?? null;
      let created = 0, skipped = 0;
      for (const it of args.items) {
        const p = byId.get(it.specId);
        if (!p || already.has(it.specId)) { skipped++; continue; }
        // owner's own product of that name, stay apart: 「奈飞」 and 「奈飞（2）」
        const sibling = sq(ctx).query("SELECT s.brand_id b FROM upstream_specs u JOIN specs s ON s.id = u.spec_id WHERE u.instance_key = ? AND u.upstream_brand = ? LIMIT 1").get(inst.key, p.brandName) as { b: number } | null;
        const brands = await db.select().from(schema.brands);
        let brandId = sibling?.b ?? 0;
        if (!brandId) {
          let name = p.brandName;
          for (let n = 2; brands.some((b) => b.name === name); n++) name = `${p.brandName}（${n}）`;
          const [brandLogo, coverUrl] = [await copyPicture(inst.baseUrl, p.brandLogoUrl, "brand"), await copyPicture(inst.baseUrl, p.brandCoverUrl, "cover")];
          brandId = (await db.insert(schema.brands).values({ name, categoryId, logoUrl: brandLogo, coverUrl }).returning({ id: schema.brands.id }))[0]!.id;
        }
        const logoUrl = await copyPicture(inst.baseUrl, p.logoUrl, "spec");
        const ins = await db.insert(schema.specs).values({ brandId, name: p.specName, description: p.description, intro: p.intro, mustRead: p.mustRead, mustReadAck: p.mustReadAck, priceYuan: it.priceYuan, inventoryMode: "unlimited", upstreamCode: String(p.specId), isSellable: 1, logoUrl }).returning({ id: schema.specs.id });
        const specId = ins[0]!.id;
        await db.insert(schema.specFulfillmentMethods).values({ specId, fulfillmentMethodId: method.id, sortOrder: 0 });
        for (const [i, m] of pays.entries()) await db.insert(schema.specPaymentMethods).values({ specId, paymentMethodId: m.id, sortOrder: i });
        sq(ctx).query("INSERT INTO upstream_specs (spec_id, instance_key, upstream_spec_id, upstream_brand, unit_usdt, stock, paused, pause_reason, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, '', ?)").run(specId, inst.key, p.specId, p.brandName, p.wholesalePriceUsdt, p.stock, now());
        created++;
      }
      enforcePlatformRules(ctx); // the shop's 禁售 word list applies to copied goods too
      await audit(ctx, auth.caller.operatorType, "upstream.imported", `instance:${inst.key}`, { created, skipped }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "ok", created, skipped };
    },
  }),
  /** 充值: the U goes straight to the supplier's own address. Opened at the supplier (exact amount on a chain it receives on). */
  adminUpstreamOpenRecharge: defineAction({
    request: z.object({ apiKey: z.string().optional(), instanceKey: z.string(), amountUsdt: z.string().min(1).max(30), chain: z.string().max(30) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), address: z.string(), amount: z.string(), network: z.string(), chains: z.array(z.object({ chain: z.string(), label: z.string() })) }),
    async handler(ctx, args) {
      const fail = (reason: string, chains: { chain: string; label: string }[] = []) => ({ ok: false, reason, address: "", amount: "", network: "", chains });
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminUpstreamOpenRecharge");
      if (!auth.ok) return fail(auth.reason);
      const inst = (await upstreams(ctx)).find((i) => i.key === args.instanceKey);
      if (!inst) return fail("not_found: 没有这个上游");
      const r = await upstreamCall(inst.baseUrl, "wholesalerOpenRecharge", { wholesalerKey: keyOf(inst), amountUsdt: args.amountUsdt, chain: args.chain });
      if (r.data.ok !== true) return fail(upstreamReason(String(r.data.reason ?? "连不上上游店铺")), ((r.data.chains ?? []) as { chain: string; label: string }[]).map((x) => ({ chain: x.chain, label: x.label })));
      const s = (r.data.status ?? {}) as { address?: string; amount?: string; network?: string };
      await audit(ctx, auth.caller.operatorType, "upstream.recharge_opened", `instance:${inst.key}`, { amountUsdt: args.amountUsdt, chain: args.chain }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", address: String(s.address ?? ""), amount: String(s.amount ?? ""), network: String(s.network ?? ""), chains: [] };
    },
  }),
  /** 充值 on a supplier without the USDT engine: the hash of the transfer to its address, checked on chain there */
  adminUpstreamSubmitTx: defineAction({
    request: z.object({ apiKey: z.string().optional(), instanceKey: z.string(), txid: z.string().min(1).max(100), amountUsdt: z.string().min(1).max(30) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), balanceUsdt: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminUpstreamSubmitTx");
      if (!auth.ok) return { ok: false, reason: auth.reason, balanceUsdt: "" };
      const inst = (await upstreams(ctx)).find((i) => i.key === args.instanceKey);
      if (!inst) return { ok: false, reason: "not_found: 没有这个上游", balanceUsdt: "" };
      const r = await upstreamCall(inst.baseUrl, "wholesalerSubmitRechargeTx", { wholesalerKey: keyOf(inst), txid: args.txid, amountUsdt: args.amountUsdt });
      if (r.data.ok !== true) return { ok: false, reason: upstreamReason(String(r.data.reason ?? "连不上上游店铺")), balanceUsdt: "" };
      await audit(ctx, auth.caller.operatorType, "upstream.recharge_submitted", `instance:${inst.key}`, { amountUsdt: args.amountUsdt }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", balanceUsdt: String(r.data.balanceUsdt ?? "") };
    },
  }),
  /** 立刻同步: the same as the 5-minute job, from the page's button (after topping up, say) */
  adminUpstreamSync: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), summary: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminUpstreamSync");
      if (!auth.ok) return { ok: false, reason: auth.reason, summary: "" };
      const r = await syncUpstreams(ctx);
      ctx.invalidateQueries();
      return { ok: r.status !== "error", reason: r.status, summary: r.summary };
    },
  }),
  /** Stop taking from this upstream: its goods go off sale, nothing is deleted */
  adminUpstreamDisconnect: defineAction({
    request: z.object({ apiKey: z.string().optional(), instanceKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), offSale: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminUpstreamDisconnect");
      if (!auth.ok) return { ok: false, reason: auth.reason, offSale: 0 };
      const inst = (await upstreams(ctx)).find((i) => i.key === args.instanceKey);
      if (!inst) return { ok: false, reason: "not_found: 没有这个上游", offSale: 0 };
      const rows = listed(ctx, inst.key);
      for (const r of rows) sq(ctx).query("UPDATE specs SET is_sellable = 0 WHERE id = ?").run(r.spec_id);
      await ctx.db<typeof schema>().update(schema.apiInstances).set({ enabled: 0 }).where(eq(schema.apiInstances.id, inst.id));
      await audit(ctx, auth.caller.operatorType, "upstream.disconnected", `instance:${inst.key}`, { offSale: rows.length }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "ok", offSale: rows.length };
    },
  }),
};
