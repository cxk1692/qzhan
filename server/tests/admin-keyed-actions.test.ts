// 2026-11-02: after a key login (密钥登录) the admin pages send the owner key only with actions whose names start with
// "admin" or that are listed in KEYED_ACTIONS (web/src/api.ts). The receiving-QR upload (paymentUploadAlipayQr) was
// in neither: it went without the key, the server answered not_logged_in, and the page logged the owner out.
// Every admin action (by its category) must be covered.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACTION_CATEGORIES } from "../src/core/action_categories";

test("every admin action gets the owner key from the admin pages (name starts with admin, or listed in KEYED_ACTIONS)", () => {
  const src = readFileSync(join(import.meta.dir, "../../web/src/api.ts"), "utf8");
  const listed = /const KEYED_ACTIONS = new Set\(\[([^\]]*)\]\)/.exec(src)?.[1] ?? "";
  const keyed = new Set([...listed.matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]));
  expect(keyed.size).toBeGreaterThan(0);
  const missing = Object.entries(ACTION_CATEGORIES)
    .filter(([name, cat]) => ["admin_read", "admin_write", "owner_only", "admin_payout"].includes(cat) && !name.startsWith("admin") && !keyed.has(name))
    .map(([name]) => name);
  expect(missing).toEqual([]);
});
