// 第 9 次核对 F (2026-11-09): the 「大幅改价要店主点头」 guard only compared an existing
// spec's priceYuan. An AI 托管 key could still sell for less through a delivery option's 加价 (¥45 + −¥40), a new spec bound to the same upstream
// at any price, or make the owner pay more for the same price by moving the spec to another upstream / flow / product code. Each is the owner's
// now, asked for with adminAiRequest kind spec_save, which runs exactly the refused save once the owner says yes.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
let key = "";
let base: Record<string, unknown> = {};
let pm: number[] = [];
async function ai(action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ action, args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const owner = (action: string, args: Record<string, unknown> = {}) => s.call(action, { apiKey: OWNER_KEY, ...args });
type Opt = { name: string; priceDeltaYuan: number; boundInstanceKey?: string };
const opts = (list: Opt[]) => list.map((o, i) => ({ description: "", boundInstanceKey: "", requiredCapability: "", requiredFieldsJson: "[]", sortOrder: i, ...o }));
const saveArgs = (spec: Record<string, unknown>, fulfillment: Opt[] = []) => ({ spec: { ...base, ...spec }, fulfillment: opts(fulfillment), payments: [], paymentMethodIds: pm, fulfillmentMethodIds: [], automationFlowIds: [] });
/** a spec the owner made: price, delivery options, upstream code */
async function ownerSpec(name: string, priceYuan: number, fulfillment: Opt[], upstreamCode = ""): Promise<number> {
  const r = await owner("adminSaveSpec", saveArgs({ id: undefined, name, priceYuan, upstreamCode }, fulfillment));
  expect(r.ok).toBe(true);
  return r.specId;
}
const optionsOf = (specId: number) => s.db.query("SELECT name, price_delta_yuan d, bound_instance_key k FROM fulfillment_options WHERE spec_id = ? ORDER BY sort_order").all(specId) as { name: string; d: number; k: string }[];
const codeOf = (specId: number) => (s.db.query("SELECT upstream_code c FROM specs WHERE id = ?").get(specId) as { c: string }).c;

beforeAll(async () => {
  s = await startServer({});
  key = (await owner("adminCreateAiOperatorKey", { name: "Muse" })).plainKey;
  const specId = (s.db.query("SELECT id FROM specs ORDER BY id LIMIT 1").get() as { id: number }).id;
  const got = await owner("adminGetSpec", { specId });
  base = { ...got.spec };
  delete base.id;
  pm = got.paymentMethodIds;
  for (const k of ["up-1", "up-2"]) s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES (?, ?, 'mock', 'mock', 1, '', '{}')").run(k, `上游 ${k}`);
}, 60_000);
afterAll(async () => { await s?.stop(); });

describe("the price a customer really pays", () => {
  test("a negative 加价 is refused (¥45 with a −¥40 option is a ¥5 spec)", async () => {
    const id = await ownerSpec("负加价", 45, [{ name: "普通", priceDeltaYuan: 0 }]);
    const r = await ai("adminSaveSpec", saveArgs({ id, name: "负加价", priceYuan: 45 }, [{ name: "普通", priceDeltaYuan: 0 }, { name: "特价", priceDeltaYuan: -40 }]));
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("ai_operator_forbidden");
    expect(r.reason).toContain("加价不能是负数");
    expect(r.reason).toContain("spec_save");
    expect(optionsOf(id)).toEqual([{ name: "普通", d: 0, k: "" }]);
  });
  test("taking an option's 加价 down counts like the price: 30% a day", async () => {
    const id = await ownerSpec("加价", 45, [{ name: "普通", priceDeltaYuan: 0 }, { name: "高级", priceDeltaYuan: 30 }]);
    // ¥75 → ¥45 for 「高级」: 40% off, with the spec price untouched
    const r = await ai("adminSaveSpec", saveArgs({ id, name: "加价", priceYuan: 45 }, [{ name: "普通", priceDeltaYuan: 0 }, { name: "高级", priceDeltaYuan: 0 }]));
    expect(r.reason).toContain("选「高级」时的售价");
    expect(optionsOf(id).find((o) => o.name === "高级")!.d).toBe(30);
    // ¥75 → ¥70 is a small step: fine
    expect((await ai("adminSaveSpec", saveArgs({ id, name: "加价", priceYuan: 45 }, [{ name: "普通", priceDeltaYuan: 0 }, { name: "高级", priceDeltaYuan: 25 }]))).ok).toBe(true);
    // and the steps add up from where the day started (75 → 70 → 60 → 50 is 33% off)
    expect((await ai("adminSaveSpec", saveArgs({ id, name: "加价", priceYuan: 45 }, [{ name: "普通", priceDeltaYuan: 0 }, { name: "高级", priceDeltaYuan: 15 }]))).ok).toBe(true);
    expect((await ai("adminSaveSpec", saveArgs({ id, name: "加价", priceYuan: 45 }, [{ name: "普通", priceDeltaYuan: 0 }, { name: "高级", priceDeltaYuan: 5 }]))).ok).toBe(false);
  });
});

describe("what the owner pays for it", () => {
  test("another product code at the same upstream: the price stays, the owner pays more. Refused", async () => {
    const id = await ownerSpec("换码", 45, [{ name: "自动", priceDeltaYuan: 0, boundInstanceKey: "up-1" }], "CHEAP-1");
    const r = await ai("adminSaveSpec", { ...saveArgs({ id, name: "换码", priceYuan: 45, upstreamCode: "PRICEY-9" }), fulfillment: [] });
    expect(r.reason).toContain("上游商品码");
    expect(codeOf(id)).toBe("CHEAP-1");
    // the same code again, or any change to a spec with no upstream, is not a swap
    expect((await ai("adminSaveSpec", { ...saveArgs({ id, name: "换码", priceYuan: 45, upstreamCode: "CHEAP-1" }), fulfillment: [] })).ok).toBe(true);
  });
  test("moving a spec onto another upstream: refused", async () => {
    const id = await ownerSpec("换上游", 45, [{ name: "自动", priceDeltaYuan: 0, boundInstanceKey: "up-1" }], "X-1");
    const r = await ai("adminSaveSpec", saveArgs({ id, name: "换上游", priceYuan: 45, upstreamCode: "X-1" }, [{ name: "自动", priceDeltaYuan: 0, boundInstanceKey: "up-2" }]));
    expect(r.reason).toContain("接上新的自动发货");
    expect(optionsOf(id)[0]!.k).toBe("up-1");
  });
  test("a new spec on an upstream: not below what the same goods cost, nor 30% under what they sell for; with nothing to compare, the owner prices it", async () => {
    const sib = await ownerSpec("老货", 45, [{ name: "自动", priceDeltaYuan: 0, boundInstanceKey: "up-1" }], "GOODS-7");
    s.db.query("INSERT INTO spec_costs (spec_id, cost_cents, updated_at) VALUES (?, 3000, ?)").run(sib, Date.now());
    const fresh = (priceYuan: number, upstreamCode = "GOODS-7") => ai("adminSaveSpec", saveArgs({ id: undefined, name: `新货 ${priceYuan} ${upstreamCode}`, priceYuan, upstreamCode }, [{ name: "自动", priceDeltaYuan: 0, boundInstanceKey: "up-1" }]));
    expect((await fresh(20)).reason).toContain("低于同一个货的进货价 ¥30.00");
    expect((await fresh(31)).reason).toContain("低了 30% 以上");
    expect((await fresh(35)).ok).toBe(true);
    expect((await fresh(99, "NEVER-SEEN")).reason).toContain("第一次定价要店主来做");
    // a new spec with no upstream (manual or codes) is the AI's to make, as before
    expect((await ai("adminSaveSpec", saveArgs({ id: undefined, name: "手动的", priceYuan: 9 }, [{ name: "人工", priceDeltaYuan: 0 }]))).ok).toBe(true);
  });
});

describe("asking the owner", () => {
  test("the refused save becomes a request in the shop's own words; yes runs exactly that save", async () => {
    const id = await ownerSpec("申请", 45, [{ name: "自动", priceDeltaYuan: 0, boundInstanceKey: "up-1" }], "A-1");
    const save = saveArgs({ id, name: "申请", priceYuan: 45, upstreamCode: "A-1" }, [{ name: "自动", priceDeltaYuan: 0, boundInstanceKey: "up-2" }]);
    expect((await ai("adminSaveSpec", save)).ok).toBe(false);
    const { spec, fulfillment, fulfillmentMethodIds, automationFlowIds } = save;
    const req = await ai("adminAiRequest", { kind: "spec_save", reason: "up-2 更便宜", save: { spec, fulfillment, fulfillmentMethodIds, automationFlowIds } });
    expect(req).toMatchObject({ ok: true, reason: "pending" });
    expect(req.summary).toContain("上游「上游 up-1」 → 上游「上游 up-2」");
    expect(req.summary).not.toContain("更便宜");
    // the AI can't sneak the money settings in
    expect((await ai("adminAiRequest", { kind: "spec_save", reason: "顺便改", save: { spec, fulfillment, payments: [{ name: "收我这", methodKey: "alipay" }] } })).reason).toStartWith("payments_not_allowed");
    expect((await owner("adminAiRequestDecide", { id: req.requestId, approve: true })).status).toBe("done");
    expect(optionsOf(id)[0]!.k).toBe("up-2");
  });
  test("a spec changed after the request: the yes does nothing", async () => {
    const id = await ownerSpec("过期", 45, [{ name: "自动", priceDeltaYuan: 0, boundInstanceKey: "up-1" }], "B-1");
    const { spec, fulfillment } = saveArgs({ id, name: "过期", priceYuan: 45, upstreamCode: "B-2" });
    const req = await ai("adminAiRequest", { kind: "spec_save", reason: "换货", save: { spec, fulfillment } });
    expect(req.ok).toBe(true);
    s.db.query("UPDATE specs SET price_yuan = 50 WHERE id = ?").run(id);
    const r = await owner("adminAiRequestDecide", { id: req.requestId, approve: true });
    expect(r.ok).toBe(false);
    expect(codeOf(id)).toBe("B-1");
  });
});

describe("从上游上架 (店主之间批发)", () => {
  test("an AI key lists the goods at no less than the upstream's wholesale price at the shop's USDT rate", async () => {
    const { belowCostRefusal } = await import("../src/modules/shop_supply");
    const byId = new Map([[7, { brandName: "奈飞", specName: "月卡", wholesalePriceUsdt: "8.50" }]]);
    expect(belowCostRefusal([{ specId: 7, priceYuan: 59 }], byId, 7)).toContain("低于进货价约 ¥60");
    expect(belowCostRefusal([{ specId: 7, priceYuan: 60 }], byId, 7)).toBe("");
    expect(belowCostRefusal([{ specId: 8, priceYuan: 1 }], byId, 7)).toBe(""); // not in the catalog: the import skips it anyway
  });
});
