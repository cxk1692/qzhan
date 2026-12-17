// 第 10 次核对 J (2026-11-11): 「立即补一批」 used to look for an open restock task and then insert one, in two steps; two clicks (or two pages,
// or a sale and a click) landing between them made two tasks, and each bought a batch. queueRestockTask does both in one statement.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { queueRestockTask } from "../src/actions";
import type { Ctx } from "../src/space-sdk";

test("one open restock task per spec, made in one statement: a second one is refused until the first is settled", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE restock_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, spec_id INTEGER NOT NULL, pool_id INTEGER NOT NULL, product_id TEXT NOT NULL DEFAULT '', qty INTEGER NOT NULL DEFAULT 30, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)");
  const ctx = { db: () => ({ $client: db }) } as unknown as Ctx;
  const t = { specId: 7, poolId: 3, productId: "P1", qty: 10 };
  const first = queueRestockTask(ctx, t);
  expect(first).toBe(1);
  expect(queueRestockTask(ctx, t)).toBeNull();
  expect(queueRestockTask(ctx, { ...t, specId: 8 })).toBe(2); // another product is its own
  for (const status of ["running", "unknown"]) {
    db.query("UPDATE restock_tasks SET status = ? WHERE id = ?").run(status, first);
    expect(queueRestockTask(ctx, t)).toBeNull();
  }
  db.query("UPDATE restock_tasks SET status = 'failed' WHERE id = ?").run(first);
  expect(queueRestockTask(ctx, t)).toBe(3);
  expect(db.query("SELECT spec_id, status, attempts, last_error FROM restock_tasks WHERE id = 3").get()).toEqual({ spec_id: 7, status: "pending", attempts: 0, last_error: "" });
});
