// 搬家：从 Q站 托管店搬进单店版. The owner of a hosted shop downloads 「导出全部数据」 (modules/shop_export.ts: a ZIP with
// 全部数据.json inside), and uploads that ZIP (or the JSON itself) here. Everything goes into this shop in one transaction:
// products, specs, 卡密 (sealed again with this shop's own key), coupons, orders and their payments, partners, wholesalers,
// articles, contact methods, page texts, the blacklist and the settings an owner could set by hand.
// Only into a new shop (no products, 卡密 or orders yet), owner only, with a fresh authenticator code, only in 单店版.
// The pictures the export carries (图片/) go into this shop's upload folders. What never comes along: the export never had passwords, key hashes or secret settings, so receiving methods arrive switched off
// (the owner fills in the keys again), partners and wholesalers get new keys, old order-lookup links stop working.
// Legal documents stay this shop's own (the hosted ones name Q站 as the technical service), the audit log starts afresh.
import { Actions, audit, checkScope } from "../actions";
import { blockedWordsIn, enforcePlatformRules, reviewList } from "../core/platform";
import { currentPlan } from "../core/plan";
import { fakaPlan, readFakaBackup, writeFaka } from "./faka_import";
import { sq } from "../core/db";
import { isSelfHosted } from "../core/hosted";
import { settingDef, validateSetting } from "../core/settings_registry";
import { defineAction, z, type ActionDef, type Ctx } from "../space-sdk";
import { encryptVoucherCode, hashVoucherCode } from "../voucher_crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zipEntries } from "../zip";
import { EXPORT_TABLES, HIDDEN_COLUMN, UPLOAD_REF } from "./shop_export";
import { publicDir } from "./restored_admin";

/** tables of the export that are not taken over */
const SKIP = new Set(["legal_documents", "audit_log"]);
/** a shop counts as new while none of these has a row (the first start leaves them empty) */
const MUST_BE_EMPTY = ["brands", "specs", "voucher_codes", "orders", "coupons", "agents", "wholesalers"];
/** 店铺资料 saved by its own form, not adminUpdateSetting */
const PROFILE_KEYS = new Set(["site_name", "site_logo_url", "company_legal_name", "company_address", "support_email", "privacy_email", "support_hours", "copyright_year"]);
/** this server's own address, never the old shop's */
const NEVER_KEYS = new Set(["deployment_domain", "production_domain", "cf_saas_cname_target"]);
/** a picture of the export (图片/<folder>/<name>): only the folders and names our uploads use */
const PICTURE = /^(logos|agent-logos|payment-assets|agent-assets|activity-assets|content-assets)\/[A-Za-z0-9][A-Za-z0-9_-]{0,120}\.(?:png|jpe?g|webp|gif|ico)$/i;

export type ImportPlan = { shop: string; exportedAt: string; counts: Record<string, number>; settings: number; warnings: string[] };

type Tables = Record<string, Record<string, unknown>[]>;
/** the JSON inside the export, from the ZIP or as it is */
type Pack = { shop: string; exportedAt: string; tables: Tables; pictures: Map<string, () => Buffer | null> };
export function readPack(file: Buffer): Pack | string {
  const isZip = file.length > 4 && file.readUInt32LE(0) === 0x04034b50;
  const entries = isZip ? zipEntries(file) : null;
  const pictures = new Map<string, () => Buffer | null>();
  for (const [name, read] of entries ?? []) {
    const at = name.indexOf("图片/");
    const rel = at >= 0 && (at === 0 || name[at - 1] === "/") ? name.slice(at + 3) : "";
    if (PICTURE.test(rel)) pictures.set(rel, read);
  }
  const jsonEntry = entries ? (entries.get("全部数据.json") ?? [...entries].find(([k]) => k.endsWith("/全部数据.json"))?.[1]) : undefined;
  const json = isZip ? (jsonEntry ? jsonEntry() : null) : file;
  if (!json) return "bad_pack: 这个 ZIP 里没有「全部数据.json」。请上传托管店后台「数据导出」下载的那个 ZIP";
  let data: unknown;
  try {
    data = JSON.parse(json.toString("utf8"));
  } catch {
    return "bad_pack: 文件打不开。请上传托管店后台「数据导出」下载的 ZIP，或者里面的「全部数据.json」";
  }
  const d = data as { shop?: unknown; exportedAt?: unknown; tables?: unknown };
  if (!d || typeof d !== "object" || !d.tables || typeof d.tables !== "object" || Array.isArray(d.tables)) return "bad_pack: 这不是 Q站 导出的数据";
  for (const rows of Object.values(d.tables as object)) if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) return "bad_pack: 这不是 Q站 导出的数据";
  return { shop: typeof d.shop === "string" ? d.shop : "", exportedAt: typeof d.exportedAt === "string" ? d.exportedAt : "", tables: d.tables as Tables, pictures };
}

const randomHex = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");

/** Checks the pack against this shop and, unless dryRun, writes it. Either all of it goes in or none. */
export async function importShopPack(ctx: Ctx, file: Buffer, dryRun: boolean): Promise<{ ok: true; plan: ImportPlan } | { ok: false; reason: string }> {
  const pack = readPack(file);
  if (typeof pack === "string") return { ok: false, reason: pack };
  const db = sq(ctx);
  const busy = MUST_BE_EMPTY.filter((t) => (db.query(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n > 0);
  if (busy.length) return { ok: false, reason: "shop_not_empty: 这家店已经有商品、卡密或订单了。搬家只能搬进一家新装好的店，免得两边的数据混在一起" };

  const warnings: string[] = [];
  const counts: Record<string, number> = {};
  const writes: { table: string; cols: string[]; rows: unknown[][] }[] = [];
  const used = new Set<string>();
  let unreadable = 0;
  for (const [table, label] of EXPORT_TABLES) {
    const rows = pack.tables[label];
    if (!rows?.length || SKIP.has(table)) continue;
    const info = db.query(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number; dflt_value: unknown; pk: number }[];
    if (!info.length) continue;
    const have = new Set(info.map((c) => c.name));
    const given = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => have.has(c) && !HIDDEN_COLUMN.test(c));
    // NOT NULL columns the export never carries (hashes): a fresh random value nobody knows, so the old one can't be used here
    const filled = info.filter((c) => c.notnull && c.dflt_value == null && !c.pk && !given.includes(c.name) && HIDDEN_COLUMN.test(c.name)).map((c) => c.name);
    const missing = info.filter((c) => c.notnull && c.dflt_value == null && !c.pk && !given.includes(c.name) && !filled.includes(c.name)).map((c) => c.name);
    if (missing.length) return { ok: false, reason: `bad_pack: 「${label}」少了 ${missing.join("、")}，可能是太旧的导出。请在托管店后台重新导出一次` };
    if (table === "voucher_codes" && have.has("code_hash")) filled.push("code_hash");
    const cols = [...given, ...filled.filter((c) => !given.includes(c))];
    const out: unknown[][] = [];
    for (const r of rows) {
      const row: Record<string, unknown> = {};
      for (const c of given) {
        const v = r[c];
        row[c] = v !== null && typeof v === "object" ? JSON.stringify(v) : v ?? null;
      }
      for (const c of filled) row[c] = randomHex();
      if (table === "voucher_codes") {
        const code = typeof row.code === "string" ? row.code : "";
        if (!code || code === "（无法解密）") { unreadable++; continue; }
        row.code = await encryptVoucherCode(code);
        if (have.has("code_hash")) row.code_hash = await hashVoucherCode(code);
      }
      if (table === "orders" && typeof row.delivery_credential === "string" && row.delivery_credential) row.delivery_credential = await encryptVoucherCode(row.delivery_credential);
      if (table === "payment_methods") row.is_active = 0;
      for (const v of Object.values(row)) if (typeof v === "string") for (const m of v.matchAll(UPLOAD_REF)) used.add(`${m[1]}/${m[2]}`);
      out.push(cols.map((c) => row[c]));
    }
    counts[label] = out.length;
    if (out.length) writes.push({ table, cols, rows: out });
  }

  // settings: only what the owner could set by hand (and passes the same check), never the receiving ones (they move money)
  const settingRows = (pack.tables["店铺设置"] ?? []) as { key?: unknown; value?: unknown }[];
  const settings: [string, string][] = [];
  for (const s of settingRows) {
    if (typeof s.key !== "string" || typeof s.value !== "string" || NEVER_KEYS.has(s.key)) continue;
    const d = settingDef(s.key);
    if (!d || d.secret || d.stepUp) continue;
    if (PROFILE_KEYS.has(s.key) ? d.type === "string" : !(await validateSetting(ctx, s.key, s.value))) settings.push([s.key, s.value]);
  }

  for (const [, v] of settings) for (const m of v.matchAll(UPLOAD_REF)) used.add(`${m[1]}/${m[2]}`);
  const missingPictures = [...used].filter((p) => !pack.pictures.has(p)).length;
  if (pack.pictures.size) counts["图片"] = pack.pictures.size;
  if (unreadable) warnings.push(`有 ${unreadable} 张卡密在旧店就打不开了（导出文件里写着「无法解密」），没有搬过来`);
  if (counts["收款方式"]) warnings.push("收款方式都先关着：钥匙没有跟着导出，请到「收款 › 收款方式」重新填好再打开");
  if (counts["合作伙伴"]) warnings.push("合作伙伴的登录钥匙没有跟着搬过来，要在「合作伙伴」里给每位重新发一把");
  if (counts["批发商"]) warnings.push("批发商的接口钥匙换了新的，要在「批发商」里重新发给对方");
  if (counts["订单"]) warnings.push("老订单都在，但顾客以前收到的查单链接打不开了；顾客来问，你在「订单 › 全部订单」里查");
  if (missingPictures) warnings.push(`有 ${missingPictures} 张图片（商品图、Logo、收款码这类）不在导出文件里，没有一起搬过来：旧店关掉以前，请在这边重新上传`);

  const plan: ImportPlan = { shop: pack.shop, exportedAt: pack.exportedAt, counts, settings: settings.length, warnings };
  if (dryRun) return { ok: true, plan };
  try {
    db.transaction(() => {
      // tables a new shop already has rows in (seeded defaults): the old shop's rows replace them, ids and all
      for (const w of writes) db.run(`DELETE FROM ${w.table}`);
      for (const w of writes) {
        const st = db.prepare(`INSERT INTO ${w.table} (${w.cols.map((c) => `"${c}"`).join(", ")}) VALUES (${w.cols.map(() => "?").join(", ")})`);
        for (const r of w.rows) st.run(...(r as never[]));
      }
      const put = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
      for (const [k, v] of settings) put.run(k, v);
    })();
  } catch (e) {
    return { ok: false, reason: `import_failed: 没有搬成，店里什么都没改（${String((e as Error)?.message ?? e).slice(0, 160)}）` };
  }
  // the pictures, once the rows are in (a new shop has none of these names; one that is already there is left alone)
  let broken = 0;
  for (const [rel, read] of pack.pictures) {
    const abs = join(publicDir(), rel);
    if (existsSync(abs)) continue;
    const data = read();
    if (!data) { broken++; continue; }
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, data);
  }
  if (broken) plan.warnings.push(`有 ${broken} 张图片在导出文件里坏了，没有放进来：请在这边重新上传`);
  return { ok: true, plan };
}

/** the first 20 of a list, and how many more */
function listSome(items: string[]): string {
  return items.length > 20 ? `${items.slice(0, 20).join("、")} 等 ${items.length} 个` : items.join("、");
}

const planOut = z.object({ shop: z.string(), exportedAt: z.string(), counts: z.record(z.string(), z.number()), settings: z.number(), warnings: z.array(z.string()) });
const empty = { shop: "", exportedAt: "", counts: {}, settings: 0, warnings: [] };

export const ShopImportActions = {
  adminImportShopPack: defineAction({
    request: z.object({ apiKey: z.string(), fileBase64: z.string().min(1), dryRun: z.boolean().default(true) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), plan: planOut }),
    async handler(ctx, args) {
      if (!isSelfHosted()) return { ok: false, reason: "self_hosted_only: 搬家只在 Q站 单店版里用", plan: empty };
      const auth = await checkScope(ctx, args.apiKey, "export:sensitive", "adminImportShopPack");
      if (!auth.ok) return { ok: false, reason: auth.reason, plan: empty };
      if (!auth.caller.isOwner) return { ok: false, reason: "forbidden: 只有店主能搬家", plan: empty };
      const r = await importShopPack(ctx, Buffer.from(args.fileBase64, "base64"), args.dryRun);
      if (!r.ok) return { ok: false, reason: r.reason, plan: empty };
      if (!args.dryRun) await audit(ctx, auth.caller.operatorType, "shop.data_imported", "shop", { from: r.plan.shop, exportedAt: r.plan.exportedAt, counts: r.plan.counts, settings: r.plan.settings }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", plan: r.plan };
    },
  }),
  // 从异次元发卡、独角数卡 Next 搬来 (modules/faka_import.ts): their database backup, looked at first, written with a fresh code
  adminImportFakaBackup: defineAction({
    request: z.object({ apiKey: z.string(), fileBase64: z.string().min(1), dryRun: z.boolean().default(true) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), plan: z.object({ from: z.string(), counts: z.record(z.string(), z.number()), warnings: z.array(z.string()) }) }),
    async handler(ctx, args) {
      const none = { from: "", counts: {}, warnings: [] };
      if (!isSelfHosted()) return { ok: false, reason: "self_hosted_only: 搬家只在 Q站 单店版里用", plan: none };
      const auth = await checkScope(ctx, args.apiKey, "export:sensitive", "adminImportFakaBackup");
      if (!auth.ok) return { ok: false, reason: auth.reason, plan: none };
      if (!auth.caller.isOwner) return { ok: false, reason: "forbidden: 只有店主能搬家", plan: none };
      const data = readFakaBackup(Buffer.from(args.fileBase64, "base64"));
      if (typeof data === "string") return { ok: false, reason: data, plan: none };
      if (!data.products.length) return { ok: false, reason: "empty_backup: 备份里没有商品", plan: none };
      const plan = fakaPlan(data);
      // what the 禁售词 will hold back, named before anything is written
      const words = currentPlan(ctx).state?.blockedWords ?? [];
      const willHold = words.length ? data.products.flatMap((p) => {
        const hit = blockedWordsIn(`${p.name} ${p.description} ${p.specs.map((s) => s.name).join(" ")}`, words);
        return hit.length ? [`「${p.name}」（碰到：${hit.join("、")}）`] : [];
      }) : [];
      if (willHold.length) plan.warnings.unshift(`有 ${willHold.length} 个商品碰到了禁售词，搬过来先不上架：${listSome(willHold)}。改好了再上架，或者到「更多功能 › 安全 › 风控」改禁售词`);
      const db = sq(ctx);
      if (MUST_BE_EMPTY.some((t) => (db.query(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n > 0)) return { ok: false, reason: "shop_not_empty: 这家店已经有商品、卡密或订单了。搬家只能搬进一家新装好的店，免得两边的数据混在一起", plan };
      if (args.dryRun) return { ok: true, reason: "ok", plan };
      const run = async (name: string, a: Record<string, unknown>) => {
        const def = (Actions as unknown as Record<string, ActionDef>)[name]!;
        const parsed = def.request.safeParse({ ...a, apiKey: args.apiKey });
        if (!parsed.success) return { ok: false, reason: `bad_input: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}` };
        return (await def.handler(ctx, parsed.data)) as Record<string, any>;
      };
      const w = await writeFaka(ctx, data, run);
      if (!w.ok) return { ok: false, reason: w.reason, plan };
      try { enforcePlatformRules(ctx); } catch { /* the jobs do it again within minutes */ }
      // after: exactly which specs were held and why (the same list 「风控」 shows)
      if (willHold.length) plan.warnings.shift();
      const why = new Map(reviewList(ctx).map((r) => [r.specId, r.words]));
      const held = w.wanted.flatMap((id) => {
        const sp = db.query("SELECT s.is_sellable v, s.name n, b.name p FROM specs s LEFT JOIN brands b ON b.id = s.brand_id WHERE s.id = ?").get(id) as { v: number; n: string; p: string | null } | null;
        if (!sp || sp.v) return [];
        const hit = why.get(id);
        return [`「${sp.p ? `${sp.p} · ` : ""}${sp.n}」${hit?.length ? `（碰到：${hit.join("、")}）` : ""}`];
      });
      if (held.length) plan.warnings.unshift(`有 ${held.length} 个规格碰到了禁售词，先没上架：${listSome(held)}。改好了再上架（禁售词在「更多功能 › 安全 › 风控」里可以改）`);
      await audit(ctx, auth.caller.operatorType, "shop.data_imported", "shop", { from: plan.from, counts: plan.counts }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", plan };
    },
  }),
};
