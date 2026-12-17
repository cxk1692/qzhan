import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { resolveWidgets } from "../src/core/widgets";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
let s: TestServer, read: string, write: string, issued = Date.now();
const owner = (name: string, args = {}) => s.call(name, { apiKey: OWNER_KEY, ...args });
async function plan(p: string, off = false) {
  const features = resolveWidgets(p, [], {}, {}).filter(k => !off || k !== "ai_operator");
  const body = Buffer.from(JSON.stringify({ shop: "connect", plan: p, features, issuedAt: ++issued, expiresAt: issued + 86400000, released: [], suspended: false, addons: [] })).toString("base64url");
  const signed = body + "." + sign(null, Buffer.from(body), privateKey).toString("base64url");
  expect((await owner("adminApplyPlanState", { signed })).ok).toBe(true);
}
function post(key: string, method: string, params = {}, extra: Record<string,string> = {}) {
  return fetch(s.url + "/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + key, ...extra },
    body: JSON.stringify({ jsonrpc: "2.0", id: method.startsWith("notifications/") ? undefined : 0, method, params }) });
}
async function rpc(key: string, method: string, params = {}) {
  const res = await post(key, method, params);
  expect(res.status).toBe(200);
  return await res.json() as any;
}
const call = (key: string, name: string, args = {}) => rpc(key, "tools/call", { name, arguments: args });
beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "connect", SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString() });
  await plan("pro");
  await owner("adminAcceptAup", { version: (await owner("adminPlanStatus")).aupVersion });
  read = (await owner("adminCreateAiOperatorKey", { name: "只看", readOnly: true })).plainKey;
  write = (await owner("adminCreateAiOperatorKey", { name: "运营" })).plainKey;
}, 60000);
afterAll(async () => { await s?.stop(); });

test("a connector gets payment readiness without the provider configuration", async () => {
  const raw = JSON.stringify({ privateTestValue: "demo-private-value" });
  s.db.query("UPDATE payment_methods SET config_json = ? WHERE method_key = 'alipay'").run(raw);
  const methods = (await owner("adminListPaymentMethods")).methods;
  expect(methods.some((m: any) => m.configJson === raw)).toBe(true);
  const result = await call(read, "adminListPaymentMethods");
  expect(JSON.stringify(result).includes("demo-private-value")).toBe(false);
  expect(JSON.parse(result.result.content[0].text).methods.find((m: any) => m.methodKey === "alipay").ready).toBe(false);
});

test("read-only permission follows the key even via the old API, including requests and notes", async () => {
  const manual = await s.call("adminAiManual", { apiKey: read });
  expect(manual.readOnly).toBe(true);
  expect((await owner("adminListAiOperatorKeys")).keys.find((k: any) => k.name === "只看").readOnly).toBe(true);
  for (const [action, args] of [["adminAiNoteAdd", { text: "abc" }], ["adminAiRequest", { kind: "refund", reason: "测试" }], ["adminUpsertCategory", { name: "新分类" }]] as const) {
    expect(manual.tools.flatMap((g: any) => g.actions.map((a: any) => a.action))).not.toContain(action);
    expect((await s.call(action, { apiKey: read, ...args })).reason).toStartWith("ai_operator_read_only");
  }
  expect((await s.call("adminLogin", { apiKey: read })).scopes).not.toContain("settings:write");
  expect((await s.call("adminAiTodo", { apiKey: read })).setup.map((i: any) => i.key)).toContain("pay");
});
test("MCP lifecycle, tools/list and business errors, no keys in schemas or results", async () => {
  const init = await rpc(read, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  expect(init).toMatchObject({ jsonrpc: "2.0", id: 0, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
  expect((await post(read, "notifications/initialized")).status).toBe(202);
  expect((await rpc(read, "ping")).result).toEqual({});
  const tools = (await rpc(read, "tools/list")).result.tools;
  expect(tools.some((t: any) => t.name === "adminAiTodo" && t.inputSchema.type === "object")).toBe(true);
  expect(tools.every((t: any) => t.annotations.readOnlyHint)).toBe(true);
  expect(JSON.stringify(tools)).not.toContain("apiKey");
  expect((await call(read, "adminAiTodo")).result.isError).toBe(false);
  const denied = await call(read, "adminAiNoteAdd", { text: "不要保存" });
  expect(denied.result.isError).toBe(true);
  expect(JSON.stringify(denied)).not.toContain(read);
  expect((await call(write, "adminAiNoteAdd", { text: "记录 contact@example.com" })).result.isError).toBe(false);
  const notes = (await call(read, "adminAiNotes")).result.content[0].text;
  expect(notes).toContain("•••@example.com");
  expect(notes).not.toContain("contact@example.com");
  expect(notes).not.toContain("不要保存");
  expect((await call(write, "adminAiNoteAdd")).result.isError).toBe(true);
  expect((await call(write, "confirmPaid", { orderId: "X" })).error.code).toBe(-32602);
  expect((await call(write, "adminAiRequestDecide")).error.code).toBe(-32602);
  expect((await call(write, "adminLogin", { apiKey: OWNER_KEY })).error.code).toBe(-32602);
  expect((await rpc(read, "unknown")).error.code).toBe(-32601);
  expect((await fetch(s.url + "/api/mcp")).status).toBe(405);
});
test("MCP accepts only operator bearer credentials, checks origin, IP, quota and revocation on each request", async () => {
  for (const bad of ["", OWNER_KEY, "sk-op-invalid"]) expect((await post(bad, "tools/list")).status).toBe(401);
  expect((await post(read, "ping", {}, { origin: "https://outside.example" })).status).toBe(403);
  const k = await owner("adminCreateAiOperatorKey", { name: "一回", dailyCap: 1, ipAllowlist: "192.0.2.1" });
  expect((await post(k.plainKey, "ping")).status).toBe(403);
  const once = () => post(k.plainKey, "tools/call", { name: "adminAiTodo" }, { "x-real-ip": "192.0.2.1" });
  expect((await once()).status).toBe(200);
  expect((await once()).status).toBe(429);
  await owner("adminUpdateAiOperatorKey", { keyId: k.keyId, disabled: true });
  expect((await once()).status).toBe(403);
});
test("current plan and the signed feature switch apply to existing keys as well", async () => {
  await plan("basic");
  expect((await owner("adminCreateAiOperatorKey", { name: "新店" })).ok).toBe(true);
  const tools = (await rpc(write, "tools/list")).result.tools.map((t: any) => t.name);
  expect(tools).toContain("adminSaveSpec");
  expect(tools).not.toContain("adminAiFaqSave");
  expect(tools).not.toContain("adminTranslateContent");
  const coupon = { kind: "coupon", reason: "店庆", coupon: { code: "ABCXYZ", couponType: "full_free" } };
  const request = await s.call("adminAiRequest", { apiKey: write, ...coupon });
  expect(request.ok).toBe(true);
  await plan("lite");
  expect((await owner("adminAiRequestDecide", { id: request.requestId, approve: true })).reason).toStartWith("plan_locked");
  expect((await s.call("adminAiRequest", { apiKey: write, ...coupon })).reason).toStartWith("plan_locked");
  expect((await call(write, "adminUpsertCoupon", { code: "PROMO", couponType: "amount_off", discountYuan: 1, maxUses: 2 })).result.isError).toBe(true);
  await plan("basic", true);
  expect((await s.call("adminListSpecs", { apiKey: write })).ok).toBe(false);
  expect((await post(read, "initialize")).status).toBe(403);
});
