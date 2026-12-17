// 2026-11-07: a shop answered 500 「database is locked」 (aiqq.io 15 times in a day, Oyi 2, demo 1). The web process never told SQLite to wait, so
// any moment the jobs process was writing, a customer's or an owner's write failed at once. The jobs process has waited up to 5 s since it was written.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer({}); }, 60_000);
afterAll(async () => { await s?.stop(); });

test("a write waits for another process's write instead of failing", async () => {
  s.db.exec("BEGIN IMMEDIATE");
  const answer = s.call("adminUpsertCategory", { apiKey: OWNER_KEY, name: "等一下", icon: "", description: "", sortOrder: 0, isActive: 1, showEmpty: 0 });
  await Bun.sleep(400);
  s.db.exec("COMMIT");
  expect((await answer).ok).toBe(true);
});
