// 商品配置检查: broken links between a sellable spec and its options,
// instances, flows and stock are listed for the admin.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 30_000);
afterAll(async () => { await s?.stop(); });
const issuesFor = async (specId: number) => (await s.call("adminProductHealth", { apiKey: OWNER_KEY })).issues.filter((i: any) => i.specId === specId).map((i: any) => i.message) as string[];

test("lists what would stop a customer or a delivery", async () => {
  // spec 1 offers library payment methods 1 and 3: switch both off
  s.db.exec("UPDATE payment_methods SET is_active = 0 WHERE id IN (1, 3)");
  expect((await issuesFor(1)).some((m) => m.includes("没有可用的付款方式"))).toBe(true);
  s.db.exec("UPDATE payment_methods SET is_active = 1 WHERE id IN (1, 3)");
  // a card-pool spec without a pool or codes
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes WHERE spec_id = 1");
  s.db.exec("DELETE FROM voucher_pools WHERE spec_id = 1");
  expect((await issuesFor(1)).some((m) => m.includes("没有绑定卡券池"))).toBe(true);
  // a 发货方式 bound to a disabled instance
  s.db.exec("UPDATE fulfillment_methods SET bound_instance_key = 'manual-main' WHERE id = 1");
  s.db.exec("UPDATE api_instances SET enabled = 0 WHERE key = 'manual-main'");
  expect((await issuesFor(1)).some((m) => m.includes("已停用"))).toBe(true);
});
