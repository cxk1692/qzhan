// 批发商单品定价 (2026-10-23, docs/plans/批发商单品定价-开发清单.md §7): one test per checklist item.
// wholesaleUnitPrice is the one pricing rule; with the master switch off it must give exactly the old
// discount formula (site-wide product rate, never a spec's fixed rate).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";
import { totpCode } from "../src/totp";

const WINDOW_MS = 4000; // the per-wholesaler order window, shortened from a minute for the test (§4.2)
const RATE = "7.23";
let s: TestServer;
let specIds: number[] = [];
const price: Record<number, number> = {};
let n = 0;

type W = { id: number; key: string; discount: number };
const W_: Record<string, W> = {};

function addWholesaler(name: string, discount: number, opts: { limit?: number; balanceMicro?: number; contact?: string } = {}): W {
  const key = `wp-${name.toLowerCase()}-key-0001`;
  const t = Date.now();
  const id = Number(s.db.query("INSERT INTO wholesalers (name, contact, api_key, discount_rate, balance_cents, rate_limit_per_min, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)")
    .run(name, opts.contact ?? "", key, discount, opts.balanceMicro ?? 1_000_000_000_000, opts.limit ?? 1000, t, t).lastInsertRowid);
  return (W_[name] = { id, key, discount });
}
function stock(specId: number, count: number) {
  const t = Date.now();
  for (let i = 0; i < count; i++) {
    const c = `WP-${specId}-${++n}`;
    s.db.query("INSERT INTO voucher_codes (pool_name, spec_id, code, code_hash, status, created_at) VALUES ('wp', ?, ?, ?, 'available', ?)").run(specId, "plain:" + c, c, t);
  }
}
const available = (specId: number) => (s.db.query("SELECT COUNT(*) AS n FROM voucher_codes WHERE spec_id = ? AND status = 'available'").get(specId) as any).n as number;
const balance = (w: W) => (s.db.query("SELECT balance_cents AS b FROM wholesalers WHERE id = ?").get(w.id) as any).b as number;
const setBalance = (w: W, micro: number) => s.db.query("UPDATE wholesalers SET balance_cents = ? WHERE id = ?").run(micro, w.id);
const orderRow = (id: string) => s.db.query("SELECT unit_price_cents AS unit, total_cents AS total, price_source AS src, quantity AS qty FROM wholesaler_orders WHERE id = ?").get(id) as { unit: number; total: number; src: string; qty: number };
const products = async (w: W) => {
  const r = await s.call("wholesalerGetProducts", { wholesalerKey: w.key });
  expect(r.ok).toBe(true);
  return r.products as { specId: number; specName: string; wholesalePriceUsdt: string; stock: number; priceType: string; priceUpdatedAt: number }[];
};
const order = (w: W, specId: number, no: string, extra: Record<string, unknown> = {}) =>
  s.call("wholesalerCreateOrder", { wholesalerKey: w.key, specId, quantity: 1, wholesalerOrderNo: no, ...extra });
const setSwitch = async (on: boolean) => expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "wholesale_spec_price_enabled", value: on ? "1" : "0" })).ok).toBe(true);
const save = (w: W, specId: number, mode: string, extra: Record<string, unknown> = {}) => s.call("adminSaveWholesalerPrice", { apiKey: OWNER_KEY, id: w.id, specId, mode, ...extra });
const setCost = async (specId: number, costCents: number) => expect((await s.call("adminSetSpecCost", { apiKey: OWNER_KEY, specId, costCents })).ok).toBe(true);
const clearCost = (specId: number) => s.db.query("DELETE FROM spec_costs WHERE spec_id = ?").run(specId);
// the formula as it was before this change (site-wide rate, the wholesaler's discount)
const rate = Number(RATE);
const oldList = (specId: number, d: number) => (((price[specId] ?? 0) / rate) * d).toFixed(4);
const oldMicro = (specId: number, d: number) => Math.round(((price[specId] ?? 0) / rate) * d * 1_000_000);
const usdt = (micro: number) => (micro / 1_000_000).toFixed(6);
const microStr = (micro: number) => (Math.round(micro) / 1_000_000).toFixed(6).replace(/\.?0+$/, ""); // as the server writes it

beforeAll(async () => {
  s = await startServer({ SA_WHOLESALE_RATE_WINDOW_MS: String(WINDOW_MS), SA_RATE_LIMIT_MAX: "1000" });
  s.db.query("INSERT INTO settings (key, value) VALUES ('global_usdt_rate', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(RATE);
  // the seed has two specs at ¥146; add two card specs with other prices
  for (const [name, yuan] of [["WP-卡券-37", 37], ["WP-卡券-23", 23]] as const) {
    s.db.query("INSERT INTO specs (brand_id, name, description, intro, must_read, price_yuan, inventory_mode, inventory_qty, low_stock_threshold, usdt_rule, is_sellable, sort_order) VALUES (1, ?, '', '', '', ?, 'pool', 0, 3, 'global', 1, 9)").run(name, yuan);
  }
  const rows = s.db.query("SELECT id, price_yuan AS p FROM specs WHERE id = 1 OR name LIKE 'WP-卡券-%' ORDER BY id").all() as { id: number; p: number }[];
  specIds = rows.map((r) => r.id);
  for (const r of rows) price[r.id] = r.p;
  s.db.exec(`UPDATE specs SET inventory_mode = 'pool', is_sellable = 1 WHERE id IN (${specIds.join(",")})`);
  // a spec with its own fixed rate: wholesale must still use the site-wide rate (§2)
  s.db.query("UPDATE specs SET usdt_rule = 'fixed', fixed_rate = '6.5' WHERE id = ?").run(specIds[2]!);
  s.db.exec(`DELETE FROM spec_costs WHERE spec_id IN (${specIds.join(",")})`);
  addWholesaler("A", 0.9);
  addWholesaler("B", 0.98);
  addWholesaler("C", 0.875);
  addWholesaler("D", 0.9);
  addWholesaler("CC", 0.9);
  addWholesaler("R", 0.9, { limit: 3 });
}, 60_000);
afterAll(async () => {
  await s?.stop();
});

test("the migration adds the table, the columns and the switch (off)", () => {
  expect((s.db.query("SELECT value FROM settings WHERE key = 'wholesale_spec_price_enabled'").get() as any).value).toBe("0");
  expect((s.db.query("SELECT unpriced_mode AS m FROM wholesalers WHERE id = ?").get(W_.A!.id) as any).m).toBe("discount");
  expect(s.db.query("SELECT name FROM sqlite_master WHERE name = 'wholesaler_spec_prices'").get()).toBeTruthy();
});

// §7.1
test("switch off: every wholesaler pays exactly the old discount price for every product, whatever rows exist", async () => {
  await setSwitch(false);
  // rows and the hidden rule are ignored while the switch is off
  const t = Date.now();
  s.db.query("INSERT INTO wholesaler_spec_prices (wholesaler_id, spec_id, mode, price_usdt_micro, allow_below_cost, updated_at, updated_by) VALUES (?, ?, 'fixed', 1234567, 0, ?, 'test')").run(W_.A!.id, specIds[0]!, t);
  s.db.query("INSERT INTO wholesaler_spec_prices (wholesaler_id, spec_id, mode, price_usdt_micro, allow_below_cost, updated_at, updated_by) VALUES (?, ?, 'hidden', NULL, 0, ?, 'test')").run(W_.A!.id, specIds[1]!, t);
  s.db.query("UPDATE wholesalers SET unpriced_mode = 'hidden' WHERE id = ?").run(W_.A!.id);
  const poolSpecs = (s.db.query("SELECT id, price_yuan AS p FROM specs WHERE is_sellable = 1 AND inventory_mode = 'pool' AND name != '内部演练规格（不售卖）'").all() as { id: number; p: number }[]);
  for (const r of poolSpecs) price[r.id] = r.p;
  for (const name of ["A", "B", "C"]) {
    const w = W_[name]!;
    const list = await products(w);
    expect(list.map((p) => p.specId).sort((a, b) => a - b)).toEqual(poolSpecs.map((r) => r.id).sort((a, b) => a - b));
    for (const p of list) {
      expect(p.wholesalePriceUsdt).toBe(oldList(p.specId, w.discount));
      expect(p.priceType).toBe("discount");
      expect(p.priceUpdatedAt).toBe(0);
    }
    for (const specId of specIds) {
      stock(specId, 1);
      const r = await order(w, specId, `OFF-${name}-${specId}`);
      expect(r.ok).toBe(true);
      const row = orderRow(r.orderId);
      expect(row.unit).toBe(oldMicro(specId, w.discount));
      expect(row.total).toBe(oldMicro(specId, w.discount));
      expect(row.src).toBe("discount");
    }
  }
  s.db.query("DELETE FROM wholesaler_spec_prices WHERE wholesaler_id = ?").run(W_.A!.id);
  s.db.query("UPDATE wholesalers SET unpriced_mode = 'discount' WHERE id = ?").run(W_.A!.id);
}, 120_000);

// §7.2
test("switch on without any price rows: same prices as before", async () => {
  await setSwitch(true);
  for (const name of ["B", "C"]) {
    const w = W_[name]!;
    for (const p of await products(w)) {
      expect(p.wholesalePriceUsdt).toBe(oldList(p.specId, w.discount));
      expect(p.priceType).toBe("discount");
    }
    stock(specIds[0]!, 1);
    const r = await order(w, specIds[0]!, `ON0-${name}`);
    expect(r.ok).toBe(true);
    expect(orderRow(r.orderId)).toMatchObject({ unit: oldMicro(specIds[0]!, w.discount), src: "discount" });
  }
}, 60_000);

// §7.3
test("fixed price: list and order use it; order keeps its price after a change; replay is not repriced", async () => {
  await setSwitch(true);
  const w = W_.B!, spec = specIds[0]!;
  const d = oldMicro(spec, w.discount);
  const p1 = Math.round(d * 1.1);
  expect((await save(w, spec, "fixed", { priceUsdt: usdt(p1) })).ok).toBe(true);
  const listed = (await products(w)).find((p) => p.specId === spec)!;
  expect(listed.priceType).toBe("fixed");
  expect(listed.wholesalePriceUsdt).toBe((p1 / 1e6).toFixed(4));
  expect(listed.priceUpdatedAt).toBeGreaterThan(0);
  stock(spec, 3);
  const r = await s.call("wholesalerCreateOrder", { wholesalerKey: w.key, specId: spec, quantity: 2, wholesalerOrderNo: "FIX-1" });
  expect(r.ok).toBe(true);
  expect(orderRow(r.orderId)).toMatchObject({ unit: p1, total: p1 * 2, src: "fixed" });
  const note = (s.db.query("SELECT note FROM wholesaler_ledger WHERE ref_id = ?").get(r.orderId) as any).note as string;
  expect(note.endsWith("专属价")).toBe(true);

  const p2 = Math.round(d * 1.2);
  expect((await save(w, spec, "fixed", { priceUsdt: usdt(p2) })).ok).toBe(true);
  expect(orderRow(r.orderId)).toMatchObject({ unit: p1, total: p1 * 2, src: "fixed" });
  const replay = await s.call("wholesalerCreateOrder", { wholesalerKey: w.key, specId: spec, quantity: 2, wholesalerOrderNo: "FIX-1" });
  expect(replay.orderId).toBe(r.orderId);
  expect(replay.totalUsdt).toBe(r.totalUsdt);
  const r2 = await order(w, spec, "FIX-2");
  expect(r2.ok).toBe(true);
  expect(orderRow(r2.orderId)).toMatchObject({ unit: p2, src: "fixed" });
  // the admin preview reads through the same rule
  const adm = await s.call("adminListWholesalerPrices", { apiKey: OWNER_KEY, id: w.id });
  const item = adm.items.find((x: any) => x.specId === spec);
  expect(item).toMatchObject({ mode: "fixed", priceUsdt: microStr(p2), liveKind: "price", liveSource: "fixed", discountUsdt: oldList(spec, w.discount) });
}, 60_000);

// §7.4
test("hidden row and unpriced_mode = hidden: not listed, order answers not_for_sale", async () => {
  await setSwitch(true);
  const b = W_.B!, c = W_.C!;
  expect((await save(b, specIds[1]!, "hidden")).ok).toBe(true);
  expect((await products(b)).some((p) => p.specId === specIds[1]!)).toBe(false);
  stock(specIds[1]!, 1);
  const before = balance(b), stockBefore = available(specIds[1]!);
  expect((await order(b, specIds[1]!, "HID-1")).reason).toBe("not_for_sale");
  expect(balance(b)).toBe(before);
  expect(available(specIds[1]!)).toBe(stockBefore);

  expect((await s.call("adminSetWholesalerUnpricedMode", { apiKey: OWNER_KEY, id: c.id, mode: "hidden" })).ok).toBe(true);
  expect((await products(c)).length).toBe(0);
  const dc = oldMicro(specIds[0]!, c.discount);
  expect((await save(c, specIds[0]!, "fixed", { priceUsdt: usdt(dc) })).ok).toBe(true);
  expect((await products(c)).map((p) => p.specId)).toEqual([specIds[0]!]);
  expect((await order(c, specIds[1]!, "HID-2")).reason).toBe("not_for_sale");
  // back to discount: everything listed again
  expect((await s.call("adminSetWholesalerUnpricedMode", { apiKey: OWNER_KEY, id: c.id, mode: "discount" })).ok).toBe(true);
  expect((await products(c)).length).toBeGreaterThan(1);
}, 60_000);

// §7.5
test("below cost: refused on save, allowed with the box; cost rising later → price_pending and one alert", async () => {
  await setSwitch(true);
  const w = W_.B!, spec = specIds[2]!;
  const d = oldMicro(spec, w.discount);
  const yuanCents = Math.round((d / 1e6) * rate * 100);
  // cost above the price: refused
  await setCost(spec, yuanCents + 500);
  const refused = await save(w, spec, "fixed", { priceUsdt: usdt(d) });
  expect(refused).toMatchObject({ ok: false, reason: "below_cost" });
  expect(s.db.query("SELECT 1 FROM wholesaler_spec_prices WHERE wholesaler_id = ? AND spec_id = ?").get(w.id, spec)).toBeNull();

  // cost below the price: saved; then the cost rises
  await setCost(spec, Math.max(1, yuanCents - 500));
  expect((await save(w, spec, "fixed", { priceUsdt: usdt(d) })).ok).toBe(true);
  await setCost(spec, yuanCents + 500);
  expect((await products(w)).some((p) => p.specId === spec)).toBe(false);
  stock(spec, 2);
  const before = balance(w), stockBefore = available(spec);
  const alerts = () => (s.db.query("SELECT COUNT(*) AS n FROM email_logs WHERE subject LIKE '%批发专属价低于成本%'").get() as any).n as number;
  const alertsBefore = alerts();
  expect((await order(w, spec, "BC-1")).reason).toBe("price_pending");
  expect((await order(w, spec, "BC-2")).reason).toBe("price_pending");
  expect(balance(w)).toBe(before);
  expect(available(spec)).toBe(stockBefore);
  expect(alerts() - alertsBefore).toBe(1);
  const thr = s.db.query("SELECT suppressed, every_min AS m FROM alert_throttle WHERE kind = ?").get(`wholesale_below_cost:${w.id}:${spec}`) as any;
  expect(thr).toMatchObject({ suppressed: 1, m: 360 });

  // with 「允许低于成本」 it saves and sells
  expect((await save(w, spec, "fixed", { priceUsdt: usdt(d), allowBelowCost: true })).ok).toBe(true);
  const r = await order(w, spec, "BC-3");
  expect(r.ok).toBe(true);
  expect(orderRow(r.orderId)).toMatchObject({ unit: d, src: "fixed" });
  clearCost(spec);
}, 60_000);

// §7.6
test("needs_confirm: 30% below or 3x above the discount price needs confirmOutlier", async () => {
  await setSwitch(true);
  const w = W_.D!, spec = specIds[0]!;
  const d = oldMicro(spec, w.discount);
  const low = await save(w, spec, "fixed", { priceUsdt: usdt(Math.round(d * 0.5)) });
  expect(low).toMatchObject({ ok: false, reason: "needs_confirm", discountUsdt: oldList(spec, w.discount) });
  expect(s.db.query("SELECT 1 FROM wholesaler_spec_prices WHERE wholesaler_id = ?").get(w.id)).toBeNull();
  expect((await save(w, spec, "fixed", { priceUsdt: usdt(Math.round(d * 3.5)) })).reason).toBe("needs_confirm");
  expect((await save(w, spec, "fixed", { priceUsdt: usdt(Math.round(d * 0.75)) })).ok).toBe(true);
  expect((await save(w, spec, "fixed", { priceUsdt: usdt(Math.round(d * 0.5)), confirmOutlier: true })).ok).toBe(true);
  expect((s.db.query("SELECT price_usdt_micro AS p FROM wholesaler_spec_prices WHERE wholesaler_id = ? AND spec_id = ?").get(w.id, spec) as any).p).toBe(Math.round(d * 0.5));
  // bad input
  expect((await save(w, spec, "fixed", { priceUsdt: "0" })).reason).toMatch(/^invalid_price/);
  expect((await save(w, spec, "fixed", { priceUsdt: "1.1234567" })).reason).toMatch(/^invalid_price/);
  // the change is audited with before and after
  const a = s.db.query("SELECT before_json AS b, after_json AS a FROM audit_log WHERE action = 'wholesaler_price.saved' AND target = ? ORDER BY id DESC LIMIT 1").get(`wholesaler:${w.id}`) as any;
  expect(JSON.parse(a.b).mode).toBe("fixed");
  expect(JSON.parse(a.a).priceUsdt).toBe(microStr(Math.round(d * 0.5)));
  // back to the discount
  expect((await save(w, spec, "discount")).ok).toBe(true);
  expect(s.db.query("SELECT 1 FROM wholesaler_spec_prices WHERE wholesaler_id = ?").get(w.id)).toBeNull();
}, 60_000);

// §7.7
test("expectedUnitPriceUsdt that does not match → price_changed; balance and stock untouched", async () => {
  await setSwitch(true);
  const w = W_.B!, spec = specIds[0]!;
  stock(spec, 2);
  const listed = (await products(w)).find((p) => p.specId === spec)!;
  const before = balance(w), stockBefore = available(spec);
  const bad = await order(w, spec, "EXP-1", { expectedUnitPriceUsdt: "0.0001" });
  expect(bad).toMatchObject({ ok: false, reason: "price_changed" });
  expect(balance(w)).toBe(before);
  expect(available(spec)).toBe(stockBefore);
  expect(s.db.query("SELECT 1 FROM wholesaler_orders WHERE wholesaler_order_no = 'EXP-1'").get()).toBeNull();
  const good = await order(w, spec, "EXP-2", { expectedUnitPriceUsdt: listed.wholesalePriceUsdt });
  expect(good.ok).toBe(true);
  // a discount price: the 4-decimal list string the wholesaler was shown matches the 6-decimal unit price
  const dw = W_.D!;
  const dl = (await products(dw)).find((p) => p.specId === specIds[1]!)!;
  expect(dl.priceType).toBe("discount");
  stock(specIds[1]!, 1);
  const ok = await order(dw, specIds[1]!, "EXP-3", { expectedUnitPriceUsdt: dl.wholesalePriceUsdt });
  expect(ok.ok).toBe(true);
  expect(orderRow(ok.orderId).unit).toBe(oldMicro(specIds[1]!, dw.discount));
}, 60_000);

// §7.8
test("two concurrent orders for different products both charge; a balance for one lets only one through", async () => {
  await setSwitch(true);
  const w = W_.CC!;
  const [s1, s2] = [specIds[0]!, specIds[1]!];
  expect((await save(w, s1, "fixed", { priceUsdt: "10", confirmOutlier: true })).ok).toBe(true);
  expect((await save(w, s2, "fixed", { priceUsdt: "12", confirmOutlier: true })).ok).toBe(true);
  setBalance(w, 1_000_000_000);
  stock(s1, 1); stock(s2, 1);
  const [a, b] = await Promise.all([order(w, s1, "CC-1a"), order(w, s2, "CC-1b")]);
  expect(a.ok && b.ok).toBe(true);
  expect(balance(w)).toBe(1_000_000_000 - 10_000_000 - 12_000_000);

  setBalance(w, 15_500_000);
  stock(s1, 1); stock(s2, 1);
  const results = await Promise.all([order(w, s1, "CC-2a"), order(w, s2, "CC-2b")]);
  expect(results.filter((r) => r.ok).length).toBe(1);
  expect(results.find((r) => !r.ok)!.reason).toBe("insufficient_balance");
  const charged = results[0]!.ok ? 10_000_000 : 12_000_000;
  expect(balance(w)).toBe(15_500_000 - charged);
  expect((s.db.query("SELECT COUNT(*) AS n FROM wholesaler_orders WHERE wholesaler_order_no IN ('CC-2a', 'CC-2b')").get() as any).n).toBe(1);
}, 60_000);

// §7.9 (§4.2)
test("rate limit: orders over rate_limit_per_min are refused, the next minute works again; queries are not limited", async () => {
  const w = W_.R!;
  // start at the beginning of a window so the four calls land in one
  while (Date.now() % WINDOW_MS > WINDOW_MS / 4) await Bun.sleep(25);
  const reasons: string[] = [];
  for (let i = 0; i < 4; i++) reasons.push((await order(w, 999_999, `RL-${i}`)).reason);
  expect(reasons).toEqual(["invalid_spec", "invalid_spec", "invalid_spec", "rate_limited"]);
  for (let i = 0; i < 5; i++) expect((await s.call("wholesalerGetProducts", { wholesalerKey: w.key })).ok).toBe(true);
  // other wholesalers are not affected
  expect((await order(W_.D!, 999_999, "RL-other")).reason).toBe("invalid_spec");
  await Bun.sleep(WINDOW_MS - (Date.now() % WINDOW_MS) + 50);
  expect((await order(w, 999_999, "RL-next")).reason).toBe("invalid_spec");
}, 60_000);

// §7.10
test("copy prices: dryRun writes nothing; the real copy makes the target's rows the source's", async () => {
  await setSwitch(true);
  const from = W_.B!, to = W_.A!;
  const rowsOf = (id: number) => s.db.query("SELECT spec_id AS spec, mode, price_usdt_micro AS p, allow_below_cost AS a FROM wholesaler_spec_prices WHERE wholesaler_id = ? ORDER BY spec_id").all(id);
  expect(rowsOf(to.id)).toEqual([]);
  const dry = await s.call("adminCopyWholesalerPrices", { apiKey: OWNER_KEY, fromId: from.id, toId: to.id, dryRun: true });
  expect(dry.ok).toBe(true);
  expect(dry.changes.length).toBe(rowsOf(from.id).length);
  expect(dry.changes[0].before.mode).toBe("discount");
  expect(rowsOf(to.id)).toEqual([]);
  const real = await s.call("adminCopyWholesalerPrices", { apiKey: OWNER_KEY, fromId: from.id, toId: to.id, dryRun: false });
  expect(real.ok).toBe(true);
  expect(rowsOf(to.id)).toEqual(rowsOf(from.id));
  const again = await s.call("adminCopyWholesalerPrices", { apiKey: OWNER_KEY, fromId: from.id, toId: to.id, dryRun: true });
  expect(again.changes).toEqual([]);
  expect((await s.call("adminCopyWholesalerPrices", { apiKey: OWNER_KEY, fromId: to.id, toId: to.id, dryRun: true })).ok).toBe(false);
}, 60_000);

test("the switch only takes 0 or 1", async () => {
  expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "wholesale_spec_price_enabled", value: "yes" })).ok).toBe(false);
});

// §7.11
type Jar = { cookie: string };
async function callC(jar: Jar, action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...(jar.cookie ? { cookie: `sa_session=${jar.cookie}` } : {}), "user-agent": "test-browser/1.0" }, body: JSON.stringify({ action, args }) });
  const set = res.headers.get("set-cookie") || "";
  const m = /sa_session=([^;]*);/.exec(set);
  if (m) jar.cookie = /Max-Age=0/.test(set) ? "" : m[1]!;
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
async function partnerSession(identity: "agent" | "wholesaler", login: string, oldKey: string): Promise<Jar> {
  const jar: Jar = { cookie: "" };
  expect((await callC(jar, "authLogin", { identity, login, password: oldKey })).ok).toBe(true);
  const pw = await callC(jar, "authSetPassword", { password: `${identity}-pw-for-tests-01` });
  const secret = new URL(pw.setupTotp.otpauthUrl).searchParams.get("secret") || "";
  s.db.query("UPDATE auth_credentials SET totp_last_step = 0").run();
  expect((await callC(jar, "authConfirmTotp", { code: totpCode(secret) })).ok).toBe(true);
  expect((await callC(jar, "authMe", {})).identity).toBe(identity);
  return jar;
}

test("partner sessions, wholesaler sessions, their keys and customers cannot call the new admin actions", async () => {
  const agentKey = "wp-agent-secret-0001", agentEmail = "wp-agent@example.com";
  s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at) VALUES ('WP 合作伙伴', '', ?, 'WPA1', 'approved', ?, ?)").run(agentEmail, await Bun.password.hash(agentKey), Date.now());
  const wsContact = "wp-wholesaler@example.com";
  const ws = addWholesaler("S", 0.9, { contact: wsContact });
  const target = W_.C!;
  const calls: [string, Record<string, unknown>][] = [
    ["adminListWholesalerPrices", { id: target.id }],
    ["adminSaveWholesalerPrice", { id: target.id, specId: specIds[0]!, mode: "hidden" }],
    ["adminCopyWholesalerPrices", { fromId: W_.B!.id, toId: target.id, dryRun: false }],
    ["adminSetWholesalerUnpricedMode", { id: target.id, mode: "hidden" }],
  ];
  const rowsBefore = JSON.stringify(s.db.query("SELECT * FROM wholesaler_spec_prices WHERE wholesaler_id = ?").all(target.id));
  const modeBefore = (s.db.query("SELECT unpriced_mode AS m FROM wholesalers WHERE id = ?").get(target.id) as any).m;
  const refused = (r: any) => {
    expect(r.ok).toBe(false);
    expect(r.items ?? []).toEqual([]);
  };
  for (const [action, args] of calls) {
    refused(await s.call(action, { apiKey: "", ...args }).catch(() => ({ ok: false }))); // customer: no key
    refused(await s.call(action, { apiKey: agentKey, ...args }));
    refused(await s.call(action, { apiKey: ws.key, ...args }));
  }
  const agentJar = await partnerSession("agent", agentEmail, agentKey);
  const wsJar = await partnerSession("wholesaler", wsContact, ws.key);
  for (const [action, args] of calls) {
    refused(await callC(agentJar, action, args).catch(() => ({ ok: false })));
    refused(await callC(wsJar, action, args).catch(() => ({ ok: false })));
  }
  expect(JSON.stringify(s.db.query("SELECT * FROM wholesaler_spec_prices WHERE wholesaler_id = ?").all(target.id))).toBe(rowsBefore);
  expect((s.db.query("SELECT unpriced_mode AS m FROM wholesalers WHERE id = ?").get(target.id) as any).m).toBe(modeBefore);
}, 120_000);
