// 搬家：从异次元发卡（acg-faka）、独角数卡 Next 搬进单店版. The owner uploads a backup of the old shop's database, never an address:
//   - 异次元: the MySQL backup (宝塔 / phpMyAdmin 「导出」, .sql, .sql.gz or a .zip with the .sql in it);
//   - 独角数卡 Next: its SQLite file (db/dujiao.db, as it is or zipped), or a PostgreSQL plain dump (pg_dump, COPY or INSERT).
// What comes over: categories, products with their 种类 / SKU as specs (price, on / off sale) and the 卡密 not yet sold, sealed with this
// shop's own key. What doesn't: orders, members and their balances, payment settings, partners, coupons, pictures (each is said).
// Only into a new shop (like the Q站 搬家), owner only, a fresh authenticator code to write. Everything is written through the shop's
// own actions (the same checks as by hand: 禁售词, names, limits); if one fails, what this import made is taken out again.
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { sq } from "../core/db";
import type { Ctx } from "../space-sdk";
import { zipEntries } from "../zip";

export type FakaKind = "acg" | "djn";
export const FAKA_LABEL: Record<FakaKind, string> = { acg: "异次元发卡", djn: "独角数卡 Next" };
type Rows = Record<string, unknown>[];
export type FakaSpec = { name: string; price: number; active: boolean; codes: string[] };
export type FakaProduct = { name: string; description: string; category: string; active: boolean; auto: boolean; specs: FakaSpec[]; note?: "docked" | "sku" | "form" };
export type FakaData = { kind: FakaKind; categories: string[]; products: FakaProduct[]; soldCodes: number };

// ---------------------------------------------------------------- reading a dump
/** MySQL (mysqldump) or PostgreSQL (pg_dump) text: the rows of the tables we want, by their name without schema or quotes */
export function readSqlDump(text: string, want: (table: string) => boolean): Map<string, Rows> {
  const pg = /PostgreSQL database dump|^COPY \S+ \(/m.test(text);
  const columns = new Map<string, string[]>();
  const out = new Map<string, Rows>();
  const add = (t: string, row: Rows[number]) => { let a = out.get(t); if (!a) out.set(t, (a = [])); a.push(row); };
  const nameOf = (raw: string) => raw.replace(/[`"]/g, "").split(".").pop()!.trim();
  // CREATE TABLE: the column order, for INSERTs that don't list them (mysqldump's default)
  for (const m of text.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([`"\w.]+)\s*\(([\s\S]*?)\n\)/g)) {
    const t = nameOf(m[1]!);
    if (!want(t)) continue;
    const cols: string[] = [];
    for (const line of m[2]!.split("\n")) {
      const c = /^\s*[`"]?([A-Za-z_][\w]*)[`"]?\s+[A-Za-z]/.exec(line);
      if (c && !/^(PRIMARY|UNIQUE|KEY|INDEX|CONSTRAINT|FOREIGN|FULLTEXT|CHECK)$/i.test(c[1]!)) cols.push(c[1]!);
    }
    columns.set(t, cols);
  }
  // COPY … FROM stdin (pg_dump's default)
  for (const m of text.matchAll(/^COPY ([`"\w.]+) \(([^)]*)\) FROM stdin;\n([\s\S]*?)\n\\\.$/gm)) {
    const t = nameOf(m[1]!);
    if (!want(t)) continue;
    const cols = m[2]!.split(",").map((c) => c.trim().replace(/"/g, ""));
    for (const line of m[3]!.split("\n")) {
      if (!line) continue;
      const cells = line.split("\t").map(copyCell);
      add(t, Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? null])));
    }
  }
  // INSERT INTO t [(cols)] VALUES (…),(…);
  const ins = /INSERT INTO ([`"\w.]+)\s*(\(([^)]*)\))?\s*VALUES\s*/gi;
  for (let m = ins.exec(text); m; m = ins.exec(text)) {
    const t = nameOf(m[1]!);
    const { tuples, end } = readTuples(text, ins.lastIndex, pg);
    ins.lastIndex = end;
    if (!want(t)) continue;
    const cols = m[3] ? m[3].split(",").map((c) => c.trim().replace(/[`"]/g, "")) : columns.get(t);
    if (!cols?.length) continue;
    for (const tu of tuples) add(t, Object.fromEntries(cols.map((c, i) => [c, tu[i] ?? null])));
  }
  return out;
}
function copyCell(v: string): string | null {
  if (v === "\\N") return null;
  return v.replace(/\\(\\|t|n|r|b|f|v|[0-7]{1,3})/g, (_, e: string) => e === "\\" ? "\\" : e === "t" ? "\t" : e === "n" ? "\n" : e === "r" ? "\r" : e === "b" ? "\b" : e === "f" ? "\f" : e === "v" ? "\v" : String.fromCharCode(parseInt(e, 8)));
}
const MYSQL_ESC: Record<string, string> = { "0": "\0", b: "\b", n: "\n", r: "\r", t: "\t", Z: "\x1a" };
/** the tuples of one VALUES list, up to its ";": strings, numbers, NULL, 0x… and _binary '…' */
function readTuples(s: string, at: number, pg: boolean): { tuples: (string | null)[][]; end: number } {
  const tuples: (string | null)[][] = [];
  let i = at;
  const n = s.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(s[i]!)) i++;
    if (s[i] === ";" || i >= n) { i++; break; }
    if (s[i] !== "(") { // not a VALUES list we understand: skip to the end of the statement
      while (i < n && s[i] !== ";") i++;
      i++;
      break;
    }
    i++;
    const row: (string | null)[] = [];
    for (;;) {
      while (i < n && /\s/.test(s[i]!)) i++;
      if (s[i] === ")") { i++; break; }
      if (s[i] === ",") { i++; continue; }
      if (s.startsWith("_binary", i)) i += 7;
      while (i < n && /\s/.test(s[i]!)) i++;
      if (s[i] === "'" || (s[i] === "E" && s[i + 1] === "'")) {
        const escapes = !pg || s[i] === "E";
        if (s[i] === "E") i++;
        i++;
        let v = "";
        for (; i < n; i++) {
          const ch = s[i]!;
          if (escapes && ch === "\\") { const e = s[i + 1]!; v += MYSQL_ESC[e] ?? e; i++; continue; }
          if (ch === "'") { if (s[i + 1] === "'") { v += "'"; i++; continue; } i++; break; }
          v += ch;
        }
        row.push(v);
      } else {
        let j = i;
        while (j < n && s[j] !== "," && s[j] !== ")") j++;
        const raw = s.slice(i, j).trim();
        i = j;
        row.push(/^null$/i.test(raw) ? null : /^0x[0-9a-f]+$/i.test(raw) ? Buffer.from(raw.slice(2), "hex").toString("utf8") : raw);
      }
    }
    tuples.push(row);
  }
  return { tuples, end: i };
}

// ---------------------------------------------------------------- which shop, and its goods
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => { const x = Number(text(v).trim()); return Number.isFinite(x) ? x : 0; };
const truthy = (v: unknown) => /^(1|t|true)$/i.test(text(v).trim());
const plain = (v: unknown, max: number) => text(v).replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, max);
/** their multi-language JSON ({"zh-CN": "…"}) or a plain string */
function lang(v: unknown): string {
  const s = text(v).trim();
  if (!s.startsWith("{")) return s;
  try {
    const o = JSON.parse(s) as Record<string, unknown>;
    const pick = o["zh-CN"] ?? o["zh-cn"] ?? o.zh ?? o["zh-TW"] ?? o["zh-tw"] ?? Object.values(o).find((x) => typeof x === "string" && x.trim());
    return typeof pick === "string" ? pick : "";
  } catch { return s; }
}
const alive = (r: Rows[number]) => r.deleted_at === null || r.deleted_at === undefined || text(r.deleted_at) === "";
/** 异次元 config: "[category]" then "名字=价格" */
function iniSection(cfg: unknown, section: string): [string, string][] {
  const out: [string, string][] = [];
  let sec = "";
  for (const line of text(cfg).split(/[\r\n]+/)) {
    const head = /^\s*\[(.*?)\]\s*$/.exec(line);
    if (head) { sec = head[1]!; continue; }
    const at = line.indexOf("=");
    if (sec === section && at > 0) out.push([line.slice(0, at), line.slice(at + 1)]);
  }
  return out;
}
const hasSection = (cfg: unknown, section: string) => new RegExp(`^\\s*\\[${section}\\]\\s*$`, "m").test(text(cfg));
function asksBuyer(widget: unknown): boolean {
  try { const w = JSON.parse(text(widget) || "[]") as unknown; return (Array.isArray(w) ? w : Object.values((w ?? {}) as object)).some((x) => (x as { type?: unknown })?.type !== "custom"); } catch { return false; }
}

function fromAcg(t: Map<string, Rows>, prefix: string): FakaData {
  const sys = (r: Rows[number]) => num(r.owner) === 0; // 0 = the shop's own; others are 商户 (分站) goods
  const cats = new Map<string, string>();
  for (const r of t.get(`${prefix}category`) ?? []) if (sys(r)) cats.set(text(r.id), plain(r.name, 60) || "未分类");
  const cards = new Map<string, Map<string, string[]>>();
  let sold = 0;
  for (const r of t.get(`${prefix}card`) ?? []) {
    if (!sys(r)) continue;
    if (num(r.status) !== 0) { sold++; continue; }
    const secret = text(r.secret).trim();
    if (!secret) continue;
    const byRace = cards.get(text(r.commodity_id)) ?? new Map<string, string[]>();
    cards.set(text(r.commodity_id), byRace);
    const race = text(r.race).trim();
    byRace.set(race, [...(byRace.get(race) ?? []), secret]);
  }
  const products: FakaProduct[] = [];
  for (const r of t.get(`${prefix}commodity`) ?? []) {
    if (!sys(r)) continue;
    const own = cards.get(text(r.id)) ?? new Map<string, string[]>();
    const races = iniSection(r.config, "category");
    const docked = !!text(r.shared_id).trim() && text(r.shared_id).trim() !== "0";
    const form = asksBuyer(r.widget), sku = hasSection(r.config, "sku");
    const auto = num(r.delivery_way) === 0 && !docked;
    const active = num(r.status) === 1;
    const specs: FakaSpec[] = races.length
      ? races.map(([race, price]) => ({ name: race.trim().slice(0, 60) || "默认", price: num(price), active, codes: own.get(race) ?? own.get(race.trim()) ?? [] }))
      : [{ name: "默认", price: num(r.price), active, codes: [...own.values()].flat() }];
    // cards of a 种类 that is no longer in the config: kept, on the first spec, so none is lost
    if (races.length) { const known = new Set(races.flatMap(([k]) => [k, k.trim()])); for (const [race, list] of own) if (!known.has(race)) specs[0]!.codes.push(...list); }
    products.push({ name: plain(r.name, 80) || `商品 ${text(r.id)}`, description: plain(r.description, 2000), category: cats.get(text(r.category_id)) ?? "", active, auto, specs, ...(docked ? { note: "docked" as const } : sku ? { note: "sku" as const } : form ? { note: "form" as const } : {}) });
  }
  return { kind: "acg", categories: [...new Set(cats.values())], products, soldCodes: sold };
}

function fromDjn(t: Map<string, Rows>): FakaData {
  const cats = new Map<string, string>();
  for (const r of (t.get("categories") ?? []).filter(alive)) cats.set(text(r.id), plain(lang(r.name_json ?? r.name), 60) || "未分类");
  const skus = new Map<string, Rows>();
  for (const r of (t.get("product_skus") ?? []).filter(alive)) skus.set(text(r.product_id), [...(skus.get(text(r.product_id)) ?? []), r]);
  const cards = new Map<string, string[]>(); // "product:sku"
  let sold = 0;
  for (const r of (t.get("card_secrets") ?? []).filter(alive)) {
    if (text(r.status) !== "available") { sold++; continue; }
    const secret = text(r.secret).trim();
    if (!secret) continue;
    const k = `${text(r.product_id)}:${num(r.sku_id)}`;
    cards.set(k, [...(cards.get(k) ?? []), secret]);
  }
  const products: FakaProduct[] = [];
  for (const p of (t.get("products") ?? []).filter(alive)) {
    const pid = text(p.id), active = truthy(p.is_active);
    const list = skus.get(pid) ?? [];
    let form = false;
    try { const f = JSON.parse(text(p.manual_form_schema_json ?? p.manual_form_schema) || "null") as unknown; form = Array.isArray(f) ? f.length > 0 : Array.isArray((f as { fields?: unknown[] } | null)?.fields) ? (f as { fields: unknown[] }).fields.length > 0 : false; } catch { form = false; }
    const docked = truthy(p.is_mapped);
    const specName = (k: Rows[number]) => {
      let v: unknown = null;
      try { v = JSON.parse(text(k.spec_values_json ?? k.spec_values) || "null"); } catch { v = null; }
      const parts = v && typeof v === "object" ? Object.values(v as Record<string, unknown>).map((x) => (typeof x === "string" ? x : lang(JSON.stringify(x)))).filter(Boolean) : [];
      return (parts.join(" ") || (list.length > 1 ? text(k.sku_code) : "")).trim().slice(0, 60) || "默认";
    };
    const specs: FakaSpec[] = list.length
      ? list.map((k) => ({ name: specName(k), price: num(k.price_amount), active: active && (k.is_active === undefined || k.is_active === null || truthy(k.is_active)), codes: cards.get(`${pid}:${text(k.id)}`) ?? [] }))
      : [{ name: "默认", price: num(p.price_amount), active, codes: [] }];
    // 卡密 put on the product, not one SKU (sku_id 0): on the first spec
    specs[0]!.codes.push(...(cards.get(`${pid}:0`) ?? []));
    products.push({ name: plain(lang(p.title_json ?? p.title), 80) || `商品 ${pid}`, description: plain(lang(p.description_json ?? p.description), 2000), category: cats.get(text(p.category_id)) ?? "", active, auto: text(p.fulfillment_type) === "auto" && !form && !docked, specs, ...(docked ? { note: "docked" as const } : form ? { note: "form" as const } : {}) });
  }
  return { kind: "djn", categories: [...new Set(cats.values())], products, soldCodes: sold };
}

const DJN_TABLES = new Set(["categories", "products", "product_skus", "card_secrets"]);
/** what's in the file: a backup we can read, or why not */
/** the most a backup may be once unpacked (a .zip / .gz is opened only up to this), and the most files a .zip may list */
export const FAKA_MAX_UNPACKED = 200 * 1024 * 1024;
export const FAKA_MAX_ZIP_FILES = 1000;
export function readFakaBackup(file: Buffer): FakaData | string {
  let buf = file;
  // a .zip: the first .sql / .db / .sqlite inside
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) {
    const entries = zipEntries(buf, FAKA_MAX_UNPACKED);
    if (entries && entries.size > FAKA_MAX_ZIP_FILES) return `bad_backup: 这个 ZIP 里文件太多（超过 ${FAKA_MAX_ZIP_FILES} 个），只把数据库备份那一个文件打包再传`;
    const hit = entries ? [...entries].find(([k]) => /\.(sql|db|sqlite3?)$/i.test(k) && !k.includes("__MACOSX")) : undefined;
    if (!hit) return "bad_backup: 这个 ZIP 里没有数据库备份（.sql 或 .db 文件）";
    const got = hit[1]();
    if (!got) return "bad_backup: ZIP 里的备份解不开，或者解开以后超过 200 MB：重新打包一次，或者只导出商品、分类、卡密这几张表";
    buf = got;
  }
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try { buf = gunzipSync(buf, { maxOutputLength: FAKA_MAX_UNPACKED }); } catch (e) {
      return (e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "bad_backup: 这个 .gz 解开以后超过 200 MB，太大了：只导出商品、分类、卡密这几张表再传" : "bad_backup: 这个 .gz 文件解不开，可能没下载完整，重新下载一次";
    }
  }
  if (buf.subarray(0, 16).toString("latin1") === "SQLite format 3\0") return readSqliteFile(buf);
  const sql = buf.toString("utf8");
  const acgPrefix = /(?:CREATE TABLE|INSERT INTO) [`"]?(\w*?)commodity[`"]?/i.exec(sql)?.[1];
  if (acgPrefix !== undefined && new RegExp(`[\`"]${acgPrefix}card[\`"]`).test(sql) && /\bdelivery_way\b/.test(sql)) {
    const t = readSqlDump(sql, (n) => [`${acgPrefix}category`, `${acgPrefix}commodity`, `${acgPrefix}card`].includes(n));
    return fromAcg(t, acgPrefix);
  }
  if (/\bcard_secrets\b/.test(sql) && /\bproduct_skus\b/.test(sql)) return fromDjn(readSqlDump(sql, (n) => DJN_TABLES.has(n)));
  return "bad_backup: 认不出这是哪家的备份。异次元要传 MySQL 数据库备份（.sql 或 .sql.gz），独角数卡 Next 要传 db 文件夹里的 dujiao.db（或者 PostgreSQL 的 .sql 备份）";
}
function readSqliteFile(buf: Buffer): FakaData | string {
  const dir = mkdtempSync(join(tmpdir(), "qz-import-"));
  const path = join(dir, "old.db");
  try {
    writeFileSync(path, buf);
    const db = new Database(path, { readonly: true });
    try {
      // someone else's file: nothing in its schema may run code, and nothing is written
      db.run("PRAGMA trusted_schema = OFF");
      db.run("PRAGMA query_only = ON");
      const have = new Set((db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
      if (!have.has("products") || !have.has("card_secrets")) return "bad_backup: 这个 .db 文件不是独角数卡 Next 的数据库（里面没有商品和卡密表）";
      const t = new Map<string, Rows>();
      for (const name of DJN_TABLES) if (have.has(name)) t.set(name, db.query(`SELECT * FROM "${name}"`).all() as Rows);
      return fromDjn(t);
    } finally { db.close(); }
  } catch {
    return "bad_backup: 这个 .db 文件打不开，可能没下载完整，或者独角数卡 Next 还开着在写：先停掉再复制一份";
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- writing it into this shop
type Run = (name: string, args: Record<string, unknown>) => Promise<Record<string, any>>;
export type FakaPlan = { from: string; counts: Record<string, number>; warnings: string[] };

/** one line of a 卡密, read like the 卡密库存 page reads a paste */
function codeType(code: string): "code" | "account" | "link" | "text" {
  if (/^https?:\/\/\S+$/i.test(code)) return "link";
  if (/\n/.test(code) || /[\u3400-\u9fff]/u.test(code)) return "text";
  if (/^[^\s:：]+\s*[:：]\s*[^\s:：]+$/u.test(code) || /^\S+[ \t]+\S+$/u.test(code)) return "account";
  return /\s/.test(code) ? "text" : "code";
}

export function fakaPlan(d: FakaData): FakaPlan {
  const specs = d.products.reduce((n, p) => n + p.specs.length, 0);
  const codes = d.products.reduce((n, p) => n + p.specs.reduce((m, s) => m + new Set(s.codes).size, 0), 0);
  const counts: Record<string, number> = { 分类: d.categories.length, 商品: d.products.length, 规格: specs, 卡密: codes };
  const warnings: string[] = [];
  const rounded = d.products.reduce((n, p) => n + p.specs.filter((s) => Math.round(s.price) !== s.price).length, 0);
  if (rounded) warnings.push(`有 ${rounded} 个价格带小数（比如 9.9），Q站 的价格按整数元算，四舍五入了：搬完到「商品」里看一眼`);
  const docked = d.products.filter((p) => p.note === "docked").length;
  if (docked) warnings.push(`有 ${docked} 个商品是从别家店对接来的，卡密不在你的备份里：搬过来是人工发货，要自动发货就到「进货 › 货源平台」把那家店接上`);
  const sku = d.products.filter((p) => p.note === "sku").length;
  if (sku) warnings.push(`有 ${sku} 个商品用了多规格（SKU），按一个规格搬过来，卡密放在一起：搬完自己拆开`);
  const form = d.products.filter((p) => p.note === "form").length;
  if (form) warnings.push(`有 ${form} 个商品要顾客下单时填资料，搬过来是人工发货；要顾客填哪些，到商品里「顾客填账号发货」重新设`);
  if (d.soldCodes) warnings.push(`已经卖出去的 ${d.soldCodes} 张卡密不搬（顾客手里已经有了）`);
  warnings.push("订单、会员和余额、收款设置、优惠券、图片都不搬：收款方式在「收款」里重新打开，商品图在「商品」里重新上传");
  return { from: FAKA_LABEL[d.kind], counts, warnings };
}

/** writes it through the shop's own actions; on the first refusal, takes out again what it made and says which product */
export async function writeFaka(ctx: Ctx, d: FakaData, run: Run): Promise<{ ok: true; wanted: number[] } | { ok: false; reason: string }> {
  const db = sq(ctx);
  const madeCats: number[] = [], madeBrands: number[] = [], madeSpecs: number[] = [];
  const payIds = (db.query("SELECT id FROM payment_methods WHERE is_active = 1 ORDER BY sort_order, id").all() as { id: number }[]).map((r) => r.id);
  const methodId = (name: string) => (db.query("SELECT id FROM fulfillment_methods WHERE name = ?").get(name) as { id: number } | null)?.id ?? 0;
  const autoId = methodId("自动发卡密"), handId = methodId("人工发货");
  const catIds = new Map<string, number>();
  const catOf = async (name: string): Promise<number> => {
    const n = name || "搬来的商品";
    const have = catIds.get(n) ?? (db.query("SELECT id FROM categories WHERE name = ?").get(n) as { id: number } | null)?.id;
    if (have) { catIds.set(n, have); return have; }
    const r = await run("adminUpsertCategory", { name: n, sortOrder: catIds.size });
    if (!r.ok) throw new Error(`分类「${n}」建不了：${r.reason}`);
    madeCats.push(r.categoryId); catIds.set(n, r.categoryId);
    return r.categoryId;
  };
  const wanted: number[] = []; // specs that were on sale in the old shop
  try {
    for (const c of d.categories) await catOf(c);
    let order = 0;
    for (const p of d.products) {
      const categoryId = await catOf(p.category);
      let b = await run("adminUpsertBrand", { name: p.name, description: p.description, categoryId, sortOrder: order++ });
      for (let k = 2; !b.ok && b.reason === "name_exists" && k < 50; k++) b = await run("adminUpsertBrand", { name: `${p.name} ${k}`, description: p.description, categoryId, sortOrder: order });
      if (!b.ok) throw new Error(`商品「${p.name}」建不了：${b.reason}`);
      madeBrands.push(b.brandId);
      const used = new Set<string>();
      for (const [i, s] of p.specs.entries()) {
        let name = s.name;
        for (let k = 2; used.has(name); k++) name = `${s.name} ${k}`;
        used.add(name);
        const auto = p.auto && !!autoId;
        const r = await run("adminSaveSpec", {
          spec: { brandId: b.brandId, name, description: "", intro: "", mustRead: "", priceYuan: Math.max(0, Math.round(s.price)), inventoryMode: auto ? "pool" : "unlimited", inventoryQty: 0, lowStockThreshold: 3, usdtRule: "global", fixedRate: null, isSellable: s.active ? 1 : 0, isFeatured: 0, sortOrder: i, allowCardAddOn: 0 },
          fulfillment: [], payments: [], paymentMethodIds: payIds, fulfillmentMethodIds: [auto ? autoId : handId].filter(Boolean), automationFlowIds: [],
        });
        if (!r.ok) throw new Error(`「${p.name} ${name}」建不了：${r.reason}`);
        madeSpecs.push(r.specId);
        if (s.active) wanted.push(r.specId);
        if (!auto) continue;
        const pool = await run("adminCreateVoucherPool", { name: `${p.name} ${name}`.slice(0, 120), specId: r.specId, lowStockThreshold: 3 });
        if (!pool.ok && !pool.poolId) throw new Error(`「${p.name} ${name}」的卡密库存建不了：${pool.reason}`);
        const codes = [...new Set(s.codes)];
        for (let at = 0; at < codes.length; at += 2000) {
          const put = await run("adminImportVoucherCodes", { specId: r.specId, codes: codes.slice(at, at + 2000).map((code) => ({ code, codeType: codeType(code) })) });
          if (!put.ok) throw new Error(`「${p.name} ${name}」的卡密放不进去：${put.reason}`);
        }
      }
    }
    return { ok: true, wanted };
  } catch (e) {
    undo(ctx, madeSpecs, madeBrands, madeCats);
    return { ok: false, reason: `import_failed: 没有搬成，已经把这次搬进来的都撤掉了（${String((e as Error)?.message ?? e).replace(/^[a-z_]+:\s*/, "").slice(0, 160)}）` };
  }
}
/** takes out what one import made: every row that points at its specs or products, them, its categories */
function undo(ctx: Ctx, specs: number[], brands: number[], cats: number[]) {
  const db = sq(ctx);
  const marks = (ids: number[]) => ids.map(() => "?").join(", ");
  const all = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name);
  const pointing = (col: string, self: string) => all.filter((t) => t !== self && (db.query(`PRAGMA table_info("${t}")`).all() as { name: string }[]).some((c) => c.name === col))
    .sort((a, b) => Number(b === "voucher_codes") - Number(a === "voucher_codes")); // codes before the pools they sit in
  db.transaction(() => {
    if (specs.length) {
      for (const t of pointing("spec_id", "specs")) db.query(`DELETE FROM "${t}" WHERE spec_id IN (${marks(specs)})`).run(...specs);
      db.query(`DELETE FROM specs WHERE id IN (${marks(specs)})`).run(...specs);
    }
    if (brands.length) {
      for (const t of pointing("brand_id", "brands")) db.query(`DELETE FROM "${t}" WHERE brand_id IN (${marks(brands)})`).run(...brands);
      db.query(`DELETE FROM brands WHERE id IN (${marks(brands)})`).run(...brands);
    }
    if (cats.length) db.query(`DELETE FROM categories WHERE id IN (${marks(cats)}) AND id NOT IN (SELECT category_id FROM brands WHERE category_id IS NOT NULL)`).run(...cats);
  })();
}
