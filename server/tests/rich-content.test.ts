// 商品富文本 + 图片上传 + 横幅和公告 (phase5-rich-content.md).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
let fake: ReturnType<typeof Bun.serve>;
let reader = "";
let A = 0, B = 0;
const AGENT_SECRET = "rich-agent-secret-01";
let brandId = 0;
const SPEC = 1;

beforeAll(async () => {
  // stand-in for the translation API: "EN:" before every text, and a script it should never get away with
  fake = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { messages: { content: string }[] };
      const items = JSON.parse(body.messages[0]!.content) as { id: string; zh: string }[];
      const out = Object.fromEntries(items.map((it) => [it.id, it.zh.includes("<") ? it.zh.replace(/>([^<]+)</g, ">EN:$1<") + "<script>alert(1)</script>" : `EN:${it.zh}`]));
      return Response.json({ content: [{ type: "text", text: JSON.stringify(out) }] });
    },
  });
  s = await startServer({ ANTHROPIC_API_BASE: `http://127.0.0.1:${fake.port}` });
  reader = (await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "reader", scopes: ["products:read", "dashboard:read"] })).plainKey;
  const t = Date.now();
  const add = async (name: string, code: string, secret = "") => Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled, secret_hash) VALUES (?, '', ?, 'approved', ?, '', 1, ?)").run(name, code, t, secret ? await Bun.password.hash(secret) : null).lastInsertRowid);
  A = await add("合作伙伴A", "711", AGENT_SECRET);
  B = await add("合作伙伴B", "722");
  brandId = (s.db.query("SELECT brand_id b FROM specs WHERE id = ?").get(SPEC) as any).b;
}, 60_000);
afterAll(async () => { await s?.stop(); fake?.stop(true); });

const setSwitch = (key: string, v: "0" | "1") => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key, value: v });
const PNG = (extra: Uint8Array = new Uint8Array()) => {
  // signature, IHDR, (extra chunks), IEND — enough structure for the metadata walk
  const chunk = (type: string, data: number[]) => [0, 0, 0, data.length, ...type.split("").map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), ...extra, ...chunk("IEND", [])]);
};
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

test("switches are off by default and nothing shows", async () => {
  for (const k of ["rich_content_enabled", "banners_enabled", "uploads_enabled"]) expect((s.db.query("SELECT value v FROM settings WHERE key = ?").get(k) as any).v).toBe("0");
  // content saved while off is stored but not shown
  expect((await s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "spec", ownerId: SPEC, field: "intro", htmlZh: "<p>介绍</p>" })).ok).toBe(true);
  expect(await s.call("getProductRichContent", { specId: SPEC })).toMatchObject({ enabled: false, introZh: "", mustReadZh: "" });
  // the seeded GPT card exists but banners are off
  expect((s.db.query("SELECT count(*) n FROM banners").get() as any).n).toBeGreaterThan(0);
  expect(await s.call("getStoreBanners", {})).toEqual({ enabled: false, banners: [] });
  expect((await s.call("trackBanner", { id: 1, kind: "view", device: "device-0001" })).reason).toBe("disabled");
  expect((await s.call("adminUploadContentImage", { apiKey: OWNER_KEY, mime: "image/png", dataBase64: b64(PNG()) })).reason).toStartWith("uploads_disabled");
  const store = await s.call("getStorefront", {});
  expect(store.settings.rich_content_enabled).toBe("0");
  expect(store.settings.banners_enabled).toBe("0");
});

test("the switches are in the settings allow-list and only take 0 / 1", async () => {
  expect((await setSwitch("rich_content_enabled", "2" as "1")).reason).toStartWith("setting_invalid");
  expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "uploads_enabled", value: "yes" })).reason).toStartWith("setting_invalid");
  expect((await s.call("adminUpdateSetting", { apiKey: reader, key: "banners_enabled", value: "1" })).reason).toStartWith("forbidden");
  for (const k of ["rich_content_enabled", "banners_enabled", "uploads_enabled"]) expect((await setSwitch(k, "1")).ok).toBe(true);
});

test("HTML is cleaned when saved and again when the storefront reads it", async () => {
  const r = await s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "spec", ownerId: SPEC, field: "intro", htmlZh: `<p onclick="x()">面额说明<script>alert(1)</script></p><img src=x onerror=alert(1)><a href="javascript:alert(1)">链接</a><style>p{}</style>` });
  expect(r.ok).toBe(true);
  const row = s.db.query("SELECT html_zh h, text_zh t FROM content_docs WHERE owner_type='spec' AND owner_id=? AND field='intro'").get(SPEC) as any;
  expect(row.h).toBe("<p>面额说明</p>链接");
  expect(row.t).toContain("面额说明");
  // a row changed behind the admin's back is still cleaned on the way out
  s.db.query("INSERT INTO content_docs (owner_type, owner_id, field, html_zh, updated_at) VALUES ('brand', ?, 'intro', ?, 0)").run(brandId, `<p>品牌介绍</p><iframe src="https://evil.example"></iframe><img src="https://evil.example/a.png"><a href="//evil.example" onmouseover="x">x</a>`);
  const c = await s.call("getProductRichContent", { specId: SPEC });
  expect(c.enabled).toBe(true);
  expect(c.introZh).toBe("<p>品牌介绍</p>x<p>面额说明</p>链接"); // brand first, then the spec's own note
  expect(c.introZh).not.toMatch(/iframe|evil|onmouseover|script/);
  // no English yet: falls back to Chinese
  expect(c.introEn).toBe(c.introZh);
});

test("a partner's key and a read-only key cannot edit descriptions, banners or upload", async () => {
  for (const key of [AGENT_SECRET, reader]) {
    expect((await s.call("adminSaveRichDoc", { apiKey: key, ownerType: "spec", ownerId: SPEC, field: "intro", htmlZh: "<p>改了</p>" })).reason).toStartWith("forbidden");
    expect((await s.call("adminSaveBanner", { apiKey: key, banner: { slot: "home_notice", textZh: "合作伙伴公告", sites: [`agent:${A}`] } })).reason).toStartWith("forbidden");
    expect((await s.call("adminUploadContentImage", { apiKey: key, mime: "image/png", dataBase64: b64(PNG()) })).reason).toStartWith("forbidden");
    expect((await s.call("adminDeleteBanner", { apiKey: key, id: 1 })).reason).toStartWith("forbidden");
  }
  expect((s.db.query("SELECT html_zh h FROM content_docs WHERE owner_type='spec' AND owner_id=? AND field='intro'").get(SPEC) as any).h).toBe("<p>面额说明</p>链接");
  // the agent portal login still works: it simply has no such action
  expect((await s.call("agentPortalLogin", { secretKey: AGENT_SECRET })).ok).toBe(true);
});

test("version history keeps every save and restores one", async () => {
  const save = (h: string) => s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "spec", ownerId: SPEC, field: "must_read", htmlZh: h });
  await save("<p>第一版</p>");
  await save("<p>第二版</p>");
  const g = await s.call("adminGetRichDoc", { apiKey: OWNER_KEY, ownerType: "spec", ownerId: SPEC, field: "must_read" });
  expect(g.versions.length).toBe(2);
  const first = g.versions[g.versions.length - 1].id;
  expect((await s.call("adminGetRichDocVersion", { apiKey: OWNER_KEY, versionId: first })).htmlZh).toBe("<p>第一版</p>");
  expect((await s.call("adminRestoreRichDocVersion", { apiKey: OWNER_KEY, versionId: first })).doc.htmlZh).toBe("<p>第一版</p>");
  const g2 = await s.call("adminGetRichDoc", { apiKey: OWNER_KEY, ownerType: "spec", ownerId: SPEC, field: "must_read" });
  expect(g2.versions.length).toBe(3);
  const c = await s.call("getProductRichContent", { specId: SPEC });
  expect(c.mustReadTextZh).toBe("第一版");
  // no document yet: the editor starts from the old plain text as paragraphs
  s.db.query("UPDATE specs SET must_read = ? WHERE id = 2").run("第一行\n第二行\n\n第二段");
  expect((await s.call("adminGetRichDoc", { apiKey: OWNER_KEY, ownerType: "spec", ownerId: 2, field: "must_read" })).prefillZh).toBe("<p>第一行<br>第二行</p><p>第二段</p>");
  // mustReadAck is untouched by any of this
  expect((s.db.query("SELECT must_read_ack a FROM specs WHERE id = ?").get(SPEC) as any).a).toBeNumber();
});

test("snippets are expanded one level and cannot be deleted while in use", async () => {
  const sn = await s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "snippet", ownerId: 0, field: "body", title: "发货说明", htmlZh: `<div data-callout="gold"><p>付款后自动发货</p></div><div data-snippet="1"></div>` });
  expect(sn.ok).toBe(true);
  expect(sn.doc.htmlZh).toBe(`<div data-callout="gold"><p>付款后自动发货</p></div>`); // no snippet inside a snippet
  expect((await s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "spec", ownerId: SPEC, field: "intro", htmlZh: `<p>面额说明</p><div data-snippet="999999"></div>` })).reason).toStartWith("bad_snippet");
  expect((await s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "spec", ownerId: SPEC, field: "intro", htmlZh: `<p>面额说明</p><div data-snippet="${sn.doc.id}"></div>` })).ok).toBe(true);
  const c = await s.call("getProductRichContent", { specId: SPEC });
  expect(c.introZh).toContain(`<div data-callout="gold"><p>付款后自动发货</p></div>`);
  expect(c.introZh).not.toContain("data-snippet");
  expect((await s.call("adminDeleteSnippet", { apiKey: OWNER_KEY, id: sn.doc.id })).reason).toStartWith("in_use");
  expect((await s.call("adminGetRichDoc", { apiKey: OWNER_KEY, ownerType: "snippet", ownerId: sn.doc.id, field: "body" })).usedBy).toEqual([{ ownerType: "spec", ownerId: SPEC, field: "intro" }]);
});

test("English: translated automatically (and cleaned), hand edits kept and only marked out of date", async () => {
  expect((await s.call("adminSetAiKeys", { apiKey: OWNER_KEY, anthropicApiKey: "test-key-not-real" })).ok).toBe(true);
  const saved = await s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "brand", ownerId: brandId, field: "must_read", htmlZh: "<p>必读</p>" });
  // translated right after the save (in the background)
  let en = "";
  for (let i = 0; i < 50 && !en; i++) { await Bun.sleep(100); en = (s.db.query("SELECT html_en h FROM content_docs WHERE id = ?").get(saved.doc.id) as any).h; }
  expect(en).toBe("<p>EN:必读</p>");
  expect((s.db.query("SELECT en_stale st, en_source src FROM content_docs WHERE id = ?").get(saved.doc.id) as any)).toEqual({ st: 0, src: "auto" });
  await s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "brand", ownerId: brandId, field: "must_read", htmlZh: "<p>必读</p>", htmlEn: "<p>Read me</p>", enMode: "manual" });
  // then changes only the Chinese: her English stays, marked stale
  await s.call("adminSaveRichDoc", { apiKey: OWNER_KEY, ownerType: "brand", ownerId: brandId, field: "must_read", htmlZh: "<p>必读（新）</p>", htmlEn: "<p>Read me</p>", enMode: "manual" });
  const r = await s.call("adminTranslateRichContent", { apiKey: OWNER_KEY });
  expect(r.ok).toBe(true);
  const row = s.db.query("SELECT html_en h, en_stale st, en_source src FROM content_docs WHERE id = ?").get(saved.doc.id) as any;
  expect(row).toEqual({ h: "<p>Read me</p>", st: 1, src: "manual" });
  // 「重新翻译」 goes back to automatic
  const rt = await s.call("adminRetranslateRichDoc", { apiKey: OWNER_KEY, docId: saved.doc.id });
  expect(rt.translated).toBe(1);
  expect(s.db.query("SELECT html_en h, en_stale st, en_source src FROM content_docs WHERE id = ?").get(saved.doc.id) as any).toEqual({ h: "<p>EN:必读（新）</p>", st: 0, src: "auto" });
  const c = await s.call("getProductRichContent", { specId: SPEC });
  expect(c.mustReadEn).toContain("EN:必读（新）");
});

test("uploads: only real PNG / JPG / WebP up to 5 MB, metadata removed, served safely", async () => {
  const up = (mime: string, data: Uint8Array) => s.call("adminUploadContentImage", { apiKey: OWNER_KEY, mime, dataBase64: b64(data) });
  // a renamed file: declared PNG, really something else
  expect((await up("image/png", new TextEncoder().encode("<svg onload=alert(1)>"))).reason).toStartWith("type_mismatch");
  expect((await up("image/png", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xd9]))).reason).toStartWith("type_mismatch");
  expect((await up("image/svg+xml", new TextEncoder().encode("<svg/>"))).reason).toStartWith("unsupported_type");
  expect((await up("image/gif", new TextEncoder().encode("GIF89a"))).reason).toStartWith("unsupported_type");
  const big = new Uint8Array(5 * 1024 * 1024 + 10); big.set(PNG().subarray(0, 8));
  const tooBig = await s.raw("adminUploadContentImage", { apiKey: OWNER_KEY, mime: "image/png", dataBase64: b64(big) });
  expect(tooBig.status === 400 || (await tooBig.json()).data?.reason?.startsWith("too_big")).toBe(true);
  // a JPEG carrying EXIF (GPS etc.): stored without it
  const exif = [0xff, 0xe1, 0x00, 0x11, ...new TextEncoder().encode("Exif\0\0GPS-DATA!")];
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, ...exif, 0xff, 0xfe, 0x00, 0x05, 0x61, 0x62, 0x63, 0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9]);
  const r = await up("image/jpeg", jpg);
  expect(r.ok).toBe(true);
  expect(r.path).toMatch(/^\/content-assets\/c-[0-9a-f]{20}\.jpg$/);
  const stored = readFileSync(join(s.dir, r.path));
  expect(Buffer.from(stored).includes(Buffer.from("Exif"))).toBe(false);
  expect(Buffer.from(stored).includes(Buffer.from("GPS-DATA"))).toBe(false);
  expect(stored[0]).toBe(0xff);
  // PNG text chunks are removed too
  const txt = [0, 0, 0, 4, 0x74, 0x45, 0x58, 0x74, 0x41, 0x42, 0x43, 0x44, 0, 0, 0, 0];
  const p = await up("image/png", PNG(new Uint8Array(txt)));
  expect(p.ok).toBe(true);
  expect(Buffer.from(readFileSync(join(s.dir, p.path))).includes(Buffer.from("tEXt"))).toBe(false);
  // served with its exact type, never sniffed, never the app page for a wrong name
  const res = await fetch(`${s.url}${r.path}`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/jpeg");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("content-security-policy")).toContain("sandbox");
  expect((await fetch(`${s.url}/content-assets/nope.png`)).status).toBe(404);
  expect((await fetch(`${s.url}/content-assets/..%2Fapp.db`)).status).toBe(404);
  await Bun.write(join(s.dir, "content-assets", "evil.html"), "<script>alert(1)</script>");
  expect((await fetch(`${s.url}/content-assets/evil.html`)).status).toBe(404);
  // the folder is part of the weekly backup set
  const { UPLOAD_DIRS } = await import("../src/jobs/backup");
  expect(UPLOAD_DIRS).toContain("content-assets");
  expect(existsSync(join(s.dir, "content-assets"))).toBe(true);
});

test("banners: per site, inside their time window, carousel at most 5, one count per device per day", async () => {
  s.db.exec("DELETE FROM banners");
  const img = (await s.call("adminUploadContentImage", { apiKey: OWNER_KEY, mime: "image/png", dataBase64: b64(PNG()) })).path;
  const save = (banner: Record<string, unknown>) => s.call("adminSaveBanner", { apiKey: OWNER_KEY, banner });
  const now = Date.now(), H = 3600_000;
  expect((await save({ slot: "home_carousel", imageDesktop: "https://evil.example/a.png", textZh: "x", sites: ["main"] })).reason).toStartWith("bad_image");
  expect((await save({ slot: "home_notice", textZh: "", sites: ["main"] })).reason).toStartWith("need_text");
  expect((await save({ slot: "home_notice", textZh: "x", sites: ["agent:999999"] })).reason).toStartWith("bad_sites");
  expect((await save({ slot: "home_notice", textZh: "x", sites: ["everyone"] })).reason).toStartWith("bad_sites");
  expect((await save({ slot: "home_notice", textZh: "x", sites: ["main"], linkType: "external", linkValue: "javascript:alert(1)" })).reason).toStartWith("bad_link");
  expect((await save({ slot: "home_notice", textZh: "x", sites: ["main"], startsAt: now, endsAt: now - 1 })).reason).toStartWith("bad_time");
  const main = await save({ slot: "home_notice", textZh: "主站公告", sites: ["main"] });
  const allAgents = await save({ slot: "home_notice", textZh: "合作伙伴站公告", sites: ["all_agents"] });
  const onlyA = await save({ slot: "category_top", imageDesktop: img, textZh: "A 的分类图", sites: [`agent:${A}`], linkType: "external", linkValue: "https://example.com/x" });
  const future = await save({ slot: "home_notice", textZh: "还没开始", sites: ["main"], startsAt: now + H });
  const expired = await save({ slot: "home_notice", textZh: "已经结束", sites: ["main"], startsAt: now - 2 * H, endsAt: now - H });
  const off = await save({ slot: "home_notice", textZh: "下架了", sites: ["main"], isActive: 0 });
  for (const b of [main, allAgents, onlyA, future, expired, off]) expect(b.ok).toBe(true);
  expect((await save({ slot: "home_notice", textZh: "支付宝付款立减", sites: ["main", "all_agents"] })).warning).toContain("支付宝");
  const texts = async (args: Record<string, unknown>) => (await s.call("getStoreBanners", args)).banners.map((b: any) => b.textZh).sort();
  expect(await texts({})).toEqual(["主站公告", "支付宝付款立减"]);
  expect(await texts({ agentRef: "711" })).toEqual(["A 的分类图", "合作伙伴站公告", "支付宝付款立减"]);
  expect(await texts({ agentRef: "722" })).toEqual(["合作伙伴站公告", "支付宝付款立减"]);
  // a window that has started counts; the admin list greys out the expired one
  s.db.query("UPDATE banners SET starts_at = ? WHERE id = ?").run(now - 1000, future.id);
  expect(await texts({})).toContain("还没开始");
  const list = await s.call("adminListBanners", { apiKey: OWNER_KEY });
  expect(list.banners.find((b: any) => b.id === expired.id)).toMatchObject({ live: false, expired: true });
  // carousel: at most 5, in the saved order
  const ids: number[] = [];
  for (let i = 0; i < 7; i++) ids.push((await save({ slot: "home_carousel", imageDesktop: img, textZh: `图${i}`, sites: ["main"], sortOrder: i })).id);
  expect((await s.call("adminReorderBanners", { apiKey: OWNER_KEY, ids: [...ids].reverse() })).ok).toBe(true);
  const car = (await s.call("getStoreBanners", {})).banners.filter((b: any) => b.slot === "home_carousel").map((b: any) => b.textZh);
  expect(car).toEqual(["图6", "图5", "图4", "图3", "图2"]);
  // counting
  expect((await s.call("trackBanner", { id: main.id, kind: "view", device: "device-aaaa" })).reason).toBe("counted");
  expect((await s.call("trackBanner", { id: main.id, kind: "view", device: "device-aaaa" })).reason).toBe("counted_today");
  expect((await s.call("trackBanner", { id: main.id, kind: "click", device: "device-aaaa" })).reason).toBe("counted");
  expect(s.db.query("SELECT impressions i, clicks c FROM banners WHERE id = ?").get(main.id) as any).toEqual({ i: 1, c: 1 });
  // banners switched off again: nothing at all
  await setSwitch("banners_enabled", "0");
  expect(await s.call("getStoreBanners", { agentRef: "711" })).toEqual({ enabled: false, banners: [] });
  await setSwitch("banners_enabled", "1");
  // every change is in the audit log with a before / after summary
  const a = s.db.query("SELECT before_json b, after_json af FROM audit_log WHERE action = 'banner.updated' OR action = 'banner.created' ORDER BY id DESC LIMIT 1").get() as any;
  expect(a.af).toContain("home_carousel");
});

test("AI 客服 reads the rich text while it is switched on", async () => {
  const { richPlainTextBySpec } = await import("../src/modules/rich_content");
  expect(typeof richPlainTextBySpec).toBe("function");
  const row = s.db.query("SELECT text_zh t FROM content_docs WHERE owner_type='spec' AND owner_id=? AND field='intro'").get(SPEC) as any;
  expect(row.t).toContain("付款后自动发货"); // snippet text included in the plain version
});
