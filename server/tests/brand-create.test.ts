// 2026-10-24: 新建品牌 failed with "NOT NULL constraint failed: brands.logo_url" (the schema had no default,
// so drizzle inserted NULL into a NOT NULL DEFAULT '' column).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 30_000);
afterAll(async () => { await s?.stop(); });

test("a new brand can be created without a logo", async () => {
  const cat = s.db.query("SELECT id FROM categories ORDER BY id LIMIT 1").get() as { id: number };
  const r = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "新品牌", categoryId: cat.id });
  expect(r).toMatchObject({ ok: true, reason: "created" });
  expect((s.db.query("SELECT logo_url AS l FROM brands WHERE id = ?").get(r.brandId) as any).l).toBe("");
});
