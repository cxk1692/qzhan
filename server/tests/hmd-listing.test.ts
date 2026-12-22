// 让货名单收录 (modules/hmd_listing.ts): the shop's own price file /bigejia.json, the owner's switch, and telling 货名单 the shop's address.
// The file holds only what the shop's page shows; off = 404; only the address is ever sent; a shop from before this version is asked, never switched on.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";
import { buildPriceFile, hmdListingTick, hmdView, noteRead, publicSite, readRegularly, reads, reportOf } from "../src/modules/hmd_listing";
import type { Ctx } from "../src/space-sdk";

const ROOT = join(import.meta.dir, "..", "..");
const SITE = "https://shop.example.com";
const SELF = { SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1", SA_SHOP_ID: "self", PAY_RETURN_BASE: SITE };
const HOUR = 3_600_000, DAY = 24 * HOUR;
const RECEIPT = "a".repeat(32);

let s: TestServer;
let db: Database;
let ctx: Ctx;
let manual = 0;
const spec: Record<string, number> = {};
const saved: Record<string, string | undefined> = {};
const setting = (k: string, v: string) => db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const file = (headers: Record<string, string> = {}, method = "GET") => fetch(`${s.url}/bigejia.json`, { method, headers });
const flip = (on: boolean) => s.call("adminHmdListingSet", { apiKey: OWNER_KEY, on });
const view = () => s.call("adminHmdListing", { apiKey: OWNER_KEY });

beforeAll(async () => {
  s = await startServer(SELF);
  for (const [k, v] of Object.entries(SELF)) { saved[k] = process.env[k]; process.env[k] = v; }
  db = new Database(join(s.dir, "app.db"));
  db.exec("PRAGMA busy_timeout=5000");
  ctx = { db: (() => drizzle(db)) as Ctx["db"], invalidateQueries() {} } as Ctx;
  setting("site_name", "小明的店");
  // one way to pay that is set up: a method no 收款 card looks after
  const pay = Number(db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('线下付款', 'offline_x', '', '', 1, 1)").run().lastInsertRowid);
  const qr = (db.query("SELECT id FROM payment_methods WHERE method_key = 'alipay'").get() as { id: number }).id;
  const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
  const brand = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "ChatGPT", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id });
  manual = (db.query("SELECT id FROM fulfillment_methods WHERE name = '人工发货'").get() as { id: number }).id;
  const add = async (key: string, name: string, over: Record<string, unknown> = {}, methods = [pay]) => {
    const r = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { brandId: brand.brandId, name, priceYuan: 30, inventoryMode: "unlimited", ...over }, fulfillment: [], payments: [], paymentMethodIds: methods, fulfillmentMethodIds: [manual], automationFlowIds: [] });
    expect([key, r.ok, r.reason]).toEqual([key, true, r.reason]);
    spec[key] = r.specId;
  };
  await add("plus", "Plus 1 个月 直充", { priceYuan: 98 });
  await add("named", "chatgpt Team 席位");
  await add("empty", "Pro 5X 直充", { inventoryMode: "limited", inventoryQty: 0 });
  await add("hidden", "还没上架的", { isSellable: 0 });
  await add("nopay", "只挂了没设置好的收款码", {}, [qr]);
}, 60_000);
afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  db?.close();
  await s?.stop();
});

describe("the price file", () => {
  test("a shop that has not been asked yet: no file, nothing sent; a file the owner put there themselves is still served", async () => {
    expect((await file()).status).toBe(404);
    const v = await view();
    expect([v.ok, v.available, v.choice, v.fileUrl]).toEqual([true, true, "", ""]);
    let asked = 0;
    expect((await hmdListingTick(ctx, async () => { asked++; return new Response("{}"); })).status).toBe("noop");
    expect(asked).toBe(0);
    writeFileSync(join(s.dir, "bigejia.json"), '{"mine":true}');
    expect(await (await file()).json()).toEqual({ mine: true });
  });

  test("on: only what the shop's page shows: name, price, 有没有货, link; the owner's old static file no longer wins", async () => {
    expect((await flip(true)).ok).toBe(true);
    const r = await file();
    expect([r.status, r.headers.get("content-type")]).toEqual([200, "application/json; charset=utf-8"]);
    const j = await r.json();
    expect(Object.keys(j).sort()).toEqual(["currency", "format", "items", "name"]);
    expect([j.format, j.name, j.currency]).toEqual(["bigejia.v1", "小明的店", "CNY"]);
    expect(j.items.sort((a: { id: string }, b: { id: string }) => Number(a.id) - Number(b.id))).toEqual([
      { id: String(spec.plus), title: "ChatGPT Plus 1 个月 直充", price: 98, status: "in_stock", url: `${SITE}/#/p/${spec.plus}` },
      { id: String(spec.named), title: "chatgpt Team 席位", price: 30, status: "in_stock", url: `${SITE}/#/p/${spec.named}` },
      { id: String(spec.empty), title: "ChatGPT Pro 5X 直充", price: 30, status: "out_of_stock", url: `${SITE}/#/p/${spec.empty}` },
    ]);
    // HEAD says the same without the body
    const h = await file({}, "HEAD");
    expect([h.status, await h.text()]).toEqual([200, ""]);
  });

  test("while no order can be made (no 人机验证 keys on a real shop) everything is 没货", async () => {
    process.env.SA_FAIL_CLOSED = "1";
    try {
      expect((await buildPriceFile(ctx, SITE)).items.every((i) => i.status === "out_of_stock")).toBe(true);
      setting("turnstile_secret_key", "plain:test-secret");
      expect((await buildPriceFile(ctx, SITE)).items.some((i) => i.status === "in_stock")).toBe(true);
    } finally {
      delete process.env.SA_FAIL_CLOSED;
      db.exec("DELETE FROM settings WHERE key = 'turnstile_secret_key'");
    }
  });

  test("the code for claiming the shop: at the top of the file as \"verify\", only a real code, gone when it is cleared", async () => {
    const code = (v: string) => s.call("adminHmdListingCode", { apiKey: OWNER_KEY, code: v });
    expect((await code(" HMD-0A1B2C3D ")).ok).toBe(true); // pasted with spaces, in capitals
    const j = await (await file()).json();
    expect([j.verify, j.name]).toEqual(["hmd-0a1b2c3d", "小明的店"]);
    expect((await view()).code).toBe("hmd-0a1b2c3d");
    for (const bad of ["0a1b2c3d", "hmd-0a1b2c3", "hmd-0a1b2c3dd", "hmd-0a1b2c3g", '<script>']) expect([bad, (await code(bad)).ok]).toEqual([bad, false]);
    expect((await (await file()).json()).verify).toBe("hmd-0a1b2c3d");
    expect((await s.call("adminHmdListingCode", { apiKey: "wrong", code: "" })).ok).toBe(false);
    expect((await code("")).ok).toBe(true);
    expect("verify" in (await (await file()).json())).toBe(false);
    // whatever else got into the setting never reaches the file
    setting("hmd_verify", "not a code");
    expect("verify" in (await buildPriceFile(ctx, SITE))).toBe(false);
    db.exec("DELETE FROM settings WHERE key = 'hmd_verify'");
  });

  test("a partner's own domain has no file: its prices are the partner's", async () => {
    db.exec("INSERT INTO agent_domains (agent_id, hostname, status, created_at) VALUES (77, 'partner.example.com', 'active', 1)");
    try {
      expect((await file({ host: "partner.example.com" })).status).toBe(404);
      expect((await file({ host: "shop.example.com" })).status).toBe(200);
    } finally {
      db.exec("DELETE FROM agent_domains WHERE hostname = 'partner.example.com'");
    }
  });

  test("货名单's own visits are written down, anybody else's are not", async () => {
    await file({ "user-agent": "Mozilla/5.0" });
    expect((await view()).lastReadAt).toBe(0);
    await file({ "user-agent": "Mozilla/5.0 (compatible; Bigejia/1.0; +https://hmd.ngo/about)" });
    expect((await view()).lastReadAt).toBeGreaterThan(Date.now() - 60_000);
  });

  test("off: 404 at once, and the change is in the 操作记录", async () => {
    expect((await flip(false)).ok).toBe(true);
    expect((await file()).status).toBe(404); // the owner's own file does not come back either: they said no
    expect((await view()).choice).toBe("0");
    const rows = db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'setting.updated' AND target = 'setting:hmd_listing'").get() as { n: number };
    expect(rows.n).toBe(2);
    expect((await s.call("adminHmdListingSet", { apiKey: "wrong", on: true })).ok).toBe(false);
  });
});

describe("telling 货名单 where the shop is", () => {
  type Call = { url: string; body: Record<string, string>; headers: Record<string, string> };
  let calls: Call[] = [];
  let answer: (b: Record<string, string>) => Response = () => new Response("{}", { status: 500 });
  const hmd = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    calls.push({ url, body, headers: init.headers as Record<string, string> });
    return answer(body);
  };
  const says = (state: string, title = state) => (b: Record<string, string>) => Response.json({ ok: true, state, title, hint: "提示", steps: ["下一步"], ...(b.url ? { receipt: RECEIPT } : {}) });
  const T = Date.now();
  beforeEach(() => {
    calls = [];
    setting("hmd_listing", "1");
    db.exec("DELETE FROM job_state WHERE key LIKE 'hmd_listing%'");
    db.query("UPDATE specs SET is_sellable = 1 WHERE id = ?").run(spec.plus!);
    db.query("UPDATE specs SET is_sellable = 1 WHERE id = ?").run(spec.named!);
  });

  test("the address and nothing else is sent, once; after that only the receipt is asked about", async () => {
    answer = says("received", "收到了");
    expect((await hmdListingTick(ctx, hmd, T)).status).toBe("ok");
    expect(calls).toEqual([{ url: "https://hmd.ngo/apply/shop", body: { url: SITE }, headers: { "content-type": "application/json", "user-agent": "qzhan" } }]);
    await hmdListingTick(ctx, hmd, T + 10 * 60_000);
    expect(calls.length).toBe(1);
    answer = says("approved", "已收录");
    await hmdListingTick(ctx, hmd, T + 21 * 60_000);
    expect(calls[1]!.body).toEqual({ receipt: RECEIPT });
    expect((await hmdView(ctx, T + 21 * 60_000)).title).toBe("已收录");
    // it is in: once a day is enough after the first day
    answer = says("priced");
    await hmdListingTick(ctx, hmd, T + 25 * HOUR);
    await hmdListingTick(ctx, hmd, T + 40 * HOUR);
    expect(calls.length).toBe(3);
  });

  test("nothing is sent before something can be bought", async () => {
    db.exec("UPDATE specs SET is_sellable = 0");
    answer = says("received");
    expect((await hmdListingTick(ctx, hmd, T)).status).toBe("noop");
    expect(calls).toEqual([]);
    expect((await hmdView(ctx, T)).title).toBe("等你上架");
  });

  test("said no: the program never asks again, the owner sees why; the switch off and on sends it once more", async () => {
    answer = says("received");
    await hmdListingTick(ctx, hmd, T);
    answer = says("refused", "没有收录");
    await hmdListingTick(ctx, hmd, T + HOUR);
    for (const d of [1, 5, 40]) await hmdListingTick(ctx, hmd, T + d * DAY);
    expect(calls.length).toBe(2);
    expect(await hmdView(ctx, T)).toEqual({ tone: "bad", title: "没有收录", text: "提示下一步" });
    await flip(false);
    await flip(true);
    answer = says("received");
    await hmdListingTick(ctx, hmd, T + 41 * DAY);
    expect(calls.at(-1)!.body).toEqual({ url: SITE });
  });

  test("not reachable or 429: tried again later and later, never sooner than it asks", async () => {
    answer = () => { throw new Error("down"); };
    expect((await hmdListingTick(ctx, hmd, T)).status).toBe("warn");
    await hmdListingTick(ctx, hmd, T + 30 * 60_000);
    expect(calls.length).toBe(1);
    answer = () => new Response("{}", { status: 429, headers: { "retry-after": "36000" } });
    await hmdListingTick(ctx, hmd, T + HOUR);
    expect(calls.length).toBe(2);
    expect(reportOf(ctx, SITE).nextAt).toBe(T + 11 * HOUR);
    expect((await hmdView(ctx, T)).text).toContain("自动再试");
  });

  test("a shop that was in but has not been read for days goes in again; one that is being read never does, also when its receipt is over", async () => {
    answer = says("received");
    await hmdListingTick(ctx, hmd, T);
    answer = says("priced");
    await hmdListingTick(ctx, hmd, T + HOUR);
    await hmdListingTick(ctx, hmd, T + 2 * DAY);
    expect(calls.map((c) => Object.keys(c.body)[0])).toEqual(["url", "receipt", "receipt"]);
    await hmdListingTick(ctx, hmd, T + 4 * DAY);
    expect(calls.slice(3).map((c) => Object.keys(c.body)[0])).toEqual(["receipt", "url"]);
    const later = T + 40 * DAY;
    for (const h of [3, 2, 1]) noteRead(ctx, later - h * HOUR);
    expect(readRegularly(ctx, later)).toBe(true);
    answer = says("unknown");
    calls = [];
    await hmdListingTick(ctx, hmd, later);
    await hmdListingTick(ctx, hmd, later + HOUR);
    expect(calls.map((c) => c.body)).toEqual([{ receipt: RECEIPT }]);
    expect((await hmdView(ctx, later)).title).toBe("已收录");
  });

  test("an answer that is not 货名单's is not believed", async () => {
    answer = () => Response.json({ ok: true, state: "received", receipt: "<b>x</b>" });
    expect((await hmdListingTick(ctx, hmd, T)).status).toBe("warn");
    expect(reportOf(ctx, SITE).receipt).toBe("");
  });

  test("only a public https name is ever sent", () => {
    expect(publicSite("https://shop.example.com")).toBe("https://shop.example.com");
    for (const u of ["http://shop.example.com", "https://localhost", "https://203.0.113.7", "https://shop.example.com:8443", "https://shop.local", "nonsense"]) expect([u, publicSite(u)]).toEqual([u, ""]);
  });

  test("the last three visits are kept, two within five minutes count once", () => {
    for (const m of [0, 1, 60, 120, 180]) noteRead(ctx, T + m * 60_000);
    expect(reads(ctx)).toEqual([60, 120, 180].map((m) => T + m * 60_000));
  });
});

describe("a hosted shop (not the owner's own server)", () => {
  test("has neither the file nor the switch", async () => {
    const h = await startServer({ SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "", SA_SHOP_ID: "hosted" }); // this process has SELF set
    try {
      h.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('hmd_listing', '1')");
      // the app page, as for any address a hosted shop does not know: not a price file
      expect((await fetch(`${h.url}/bigejia.json`)).headers.get("content-type")).toContain("text/html");
      expect((await h.call("adminHmdListing", { apiKey: OWNER_KEY })).available).toBe(false);
      expect((await h.call("adminHmdListingSet", { apiKey: OWNER_KEY, on: true })).ok).toBe(false);
      expect((await h.call("adminHmdListingCode", { apiKey: OWNER_KEY, code: "hmd-0a1b2c3d" })).ok).toBe(false);
    } finally {
      await h.stop();
    }
  }, 60_000);
});

describe("installing", () => {
  const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
  /** the question part of install.sh, run on its own */
  function ask(env: Record<string, string>): string {
    const src = read("install.sh");
    const from = src.indexOf('if [ -n "$OLD_DATA" ]; then HMD=""'), to = src.indexOf("\nfi\n", from) + 4;
    expect(from).toBeGreaterThan(0);
    const dir = mkdtempSync(join(tmpdir(), "qzhan-hmd-"));
    try {
      const f = join(dir, "q.sh");
      writeFileSync(f, `set -euo pipefail\nyes_no() { [ "$ANSWER" != n ]; }\n${src.slice(from, to)}printf 'HMD=%s' "$HMD"\n`);
      const r = Bun.spawnSync(["bash", f], { env: { PATH: process.env.PATH ?? "", OLD_DATA: "", HMD: "", ANSWER: "", ...env } });
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().split("HMD=").at(-1)!;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("asked once: Enter = yes, n = no, --hmd / --no-hmd are not asked; old data keeps the shop's own choice", () => {
    expect([ask({}), ask({ ANSWER: "n" }), ask({ HMD: "0" }), ask({ HMD: "1", ANSWER: "n" }), ask({ OLD_DATA: "1", HMD: "1" })]).toEqual(["1", "0", "0", "1", ""]);
  });

  test("the answer reaches the shop: .env → compose.yaml → the first start, and only the first", () => {
    expect(read("install.sh")).toContain('echo "QZHAN_HMD=$HMD"');
    expect(read("compose.yaml")).toContain("QZHAN_ADMIN_HMD: ${QZHAN_HMD:-}");
    const start = read("docker/start.ts");
    const first = start.slice(start.indexOf("async function firstRun"), start.indexOf("async function backup"));
    expect(first).toContain('if (hmd === "1" || hmd === "0") put.run("hmd_listing", hmd);');
    expect(start.split("QZHAN_ADMIN_HMD").length).toBe(2);
  });

  test("README, the script and the guide say what is sent and how to turn it off; one line to install, never curl | bash", () => {
    const one = "curl -fsSLO https://github.com/sanqian30006688/qzhan/releases/latest/download/install.sh && sudo bash install.sh";
    expect(read("README.md")).toContain(`\n${one}\n`);
    expect(read("install.sh")).toContain(`#   ${one}\n`);
    for (const f of ["README.md", "docs/owner-guide.md", "CHANGELOG.md"]) {
      expect([f, read(f).includes("bigejia.json"), read(f).includes("关掉")]).toEqual([f, true, true]);
    }
  });
});

test("a link to a product opens it with 商品分享 off too, in every 店铺样式", () => {
  const app = readFileSync(join(ROOT, "web", "src", "App.tsx"), "utf8");
  expect(app).toContain("hash.match(/^#\\/(?:buy|p)\\/(\\d{1,9})$/)");
  const at = app.indexOf("const openFromHash");
  expect(at).toBeGreaterThan(0);
  expect(app.slice(at - 200, at)).not.toContain("!shareOn");
});
