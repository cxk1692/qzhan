// 同一设备 / IP 最多 10 笔没完成的订单 (2026-10-18). 2026-11-02 (code check 5): counted in the database through the
// ip / device_code indexes instead of reading every order on each new order. Finished, refused, refunded and voided
// orders free a slot; orders from another device do not count.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startServer, type TestServer } from "./helpers";

let s: TestServer;
let n = 0;
beforeAll(async () => { s = await startServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

const order = (deviceCode: string) => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: `limit-${++n}@example.com`, lookupPassword: "lookup-1234", deviceCode });

test("ten unfinished orders from one device stop the eleventh; a finished, refunded or voided one frees a slot", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    const o = await order("dev-limit-a");
    expect(o.ok).toBe(true);
    ids.push(o.order.id);
  }
  expect((await order("dev-limit-a")).reason).toStartWith("too_many_unfinished_orders");
  expect((await order("dev-limit-b")).ok).toBe(true); // another device is not counted
  for (const [id, set] of [[ids[0], "status = '已交付'"], [ids[1], "status = '已退款'"], [ids[2], "voided = 1"]] as const) {
    s.db.query(`UPDATE orders SET ${set} WHERE id = ?`).run(id);
    expect((await order("dev-limit-a")).ok).toBe(true);
    expect((await order("dev-limit-a")).reason).toStartWith("too_many_unfinished_orders");
  }
}, 120_000);
