// 添加到手机主屏幕: a hosted shop's manifest names
// a 192 and a 512 icon (Chrome's 「安装应用」 needs both): the owner's own when made, else the logo as before, else ours. The owner's
// browser makes the PNGs; the shop keeps only real PNGs of exactly those sizes. The tip in the shop follows the widget (shop_off) and
// the owner's switch.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { WIDGETS, resolveWidgets } from "../src/core/widgets";
import { PLAN_FEATURES, STOREFRONT_FEATURES } from "../src/core/plan";
import { pngSize } from "../src/modules/home_screen";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const CRC = (() => { const t: number[] = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t.push(c >>> 0); } return t; })();
const crc32 = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
  return Buffer.concat([head, data, crc]);
}
/** a plain one-colour PNG, w × h */
function png(w: number, h = w, extra?: Buffer): string {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows.set([0x2f, 0x6b, 0xff], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), ...(extra ? [extra] : []), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]).toString("base64");
}
const icons = () => ({ s180: png(180), s192: png(192), s512: png(512) });

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "homescr";
let issued = Date.now();
function signed(features: string[]): string {
  const state = { shop: SHOP, plan: "basic", expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], features, issuedAt: ++issued };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

test("the widget is in every plan, is a PLAN_FEATURES key and something the shop page can be told it lacks", () => {
  const w = WIDGETS.find((x) => x.key === "home_screen");
  expect(w?.tiers).toEqual(["lite", "basic", "pro", "flagship"]);
  expect(w?.group).toBe("外观");
  expect(PLAN_FEATURES.home_screen?.actions).toEqual(["adminSaveHomeIcons"]);
  expect(STOREFRONT_FEATURES as readonly string[]).toContain("home_screen");
  for (const plan of ["basic", "pro", "flagship"]) expect(resolveWidgets(plan, [], {}, {})).toContain("home_screen");
  expect(resolveWidgets("pro", [], { home_screen: ["flagship"] }, {})).not.toContain("home_screen");
});

test("pngSize reads a PNG's own width and height, nothing else", () => {
  expect(pngSize(Buffer.from(png(192), "base64"))).toEqual({ w: 192, h: 192 });
  expect(pngSize(Buffer.from(png(30, 20), "base64"))).toEqual({ w: 30, h: 20 });
  expect(pngSize(Buffer.from("RIFF0000WEBPVP8X0000000000000000"))).toBeNull();
});

describe("a hosted shop", () => {
  let s: TestServer;
  const manifest = async () => (await (await fetch(`${s.url}/manifest.webmanifest`)).json()) as { id: string; icons: { src: string; sizes: string; type?: string }[] };
  const page = async () => { await Bun.write(join(s.dir, "index.html"), "<!doctype html><html><head><title>AI基地</title></head><body>app</body></html>"); return (await fetch(`${s.url}/`)).text(); };
  const setting = (k: string) => (s.db.query("SELECT value FROM settings WHERE key = ?").get(k) as { value: string } | null)?.value;
  const audits = (a: string) => (s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = ?").get(a) as { n: number }).n;
  const save = (from: "logo" | "upload", over: Record<string, string> = {}, apiKey: string | null = OWNER_KEY) => s.call("adminSaveHomeIcons", { ...(apiKey === null ? {} : { apiKey }), from, ...icons(), ...over });

  beforeAll(async () => {
    s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(), PAY_RETURN_BASE: "https://shop.example" });
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true);
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('site_name', '小店 Shop')");
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("no logo: our own 180 / 192 / 512 icons, with their sizes (Chrome's 「安装应用」 needs a 192 and a 512)", async () => {
    const m = await manifest();
    expect(m).toMatchObject({ id: "/", name: "小店 Shop", start_url: "/", display: "standalone", lang: "zh-CN" });
    expect(m.icons).toEqual([
      { src: "/assets/home-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/assets/home-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ]);
    expect(await page()).toContain('<link rel="apple-touch-icon" href="/assets/home-icon-180.png" />');
    // the files ship with the page (web/public/assets)
    for (const n of [180, 192, 512]) expect(pngSize(new Uint8Array(await Bun.file(join(import.meta.dir, `../../web/public/assets/home-icon-${n}.png`)).arrayBuffer()))).toEqual({ w: n, h: n });
  });

  test("a logo and no icons made from it: the logo as it is, as before (its type only when its name says it)", async () => {
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('site_logo_url', 'https://img.example/logo')");
    expect((await manifest()).icons).toEqual([{ src: "https://img.example/logo", sizes: "any", purpose: "any" }]);
    expect(await page()).toContain('<link rel="apple-touch-icon" href="https://img.example/logo" />');
    s.db.exec("UPDATE settings SET value = '/logos/x.webp' WHERE key = 'site_logo_url'");
    expect((await manifest()).icons).toEqual([{ src: "/logos/x.webp", sizes: "any", type: "image/webp", purpose: "any" }]);
  });

  test("only real PNGs of exactly 180, 192 and 512, from the owner", async () => {
    expect((await save("upload", {}, null)).ok).toBe(false); // no key
    expect((await save("upload", {}, "wrong-key-0000000000")).ok).toBe(false);
    expect((await save("upload", { s192: png(190) })).reason).toStartWith("bad_size:");
    expect((await save("upload", { s512: png(512, 500) })).reason).toStartWith("bad_size:");
    expect((await save("upload", { s180: Buffer.from("GIF89a not a png").toString("base64") })).reason).toStartWith("bad_size:");
    expect((await save("upload", { s180: "%%%" })).reason).toStartWith("bad_data:");
    expect(setting("home_icon_stamp") ?? "").toBe("");
    expect(audits("shop.home_icon_saved")).toBe(0);
  });

  test("a picture the owner picked: the shop's own icons from then on, the text blocks taken out", async () => {
    const r = await save("upload", { s512: png(512, 512, chunk("tEXt", Buffer.from("Comment\0secret camera serial"))) });
    expect(r).toMatchObject({ ok: true, reason: "saved" });
    const stamp = r.stamp as string;
    expect(setting("home_icon_stamp")).toBe(stamp);
    expect(setting("home_icon_from")).toBe("upload");
    const m = await manifest();
    expect(m.icons).toEqual([
      { src: `/logos/home-${stamp}-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `/logos/home-${stamp}-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
    ]);
    expect(await page()).toContain(`<link rel="apple-touch-icon" href="/logos/home-${stamp}-180.png" />`);
    const got = await fetch(`${s.url}/logos/home-${stamp}-512.png`);
    expect(got.status).toBe(200);
    const bytes = new Uint8Array(await got.arrayBuffer());
    expect(pngSize(bytes)).toEqual({ w: 512, h: 512 });
    expect(Buffer.from(bytes).includes("secret camera serial")).toBe(false);
    expect(audits("shop.home_icon_saved")).toBe(1);
    // a picture stays when the logo changes
    s.db.exec("UPDATE settings SET value = '/logos/y.png' WHERE key = 'site_logo_url'");
    expect((await manifest()).icons[0]!.src).toBe(`/logos/home-${stamp}-192.png`);
  });

  test("made from the logo: follows the logo (a new logo goes back to the logo itself until the owner makes them again); the old files go", async () => {
    const old = setting("home_icon_stamp")!;
    const r = await save("logo");
    expect(r.ok).toBe(true);
    expect(setting("home_icon_from")).toBe("/logos/y.png");
    for (const n of [180, 192, 512]) expect(existsSync(join(s.dir, "logos", `home-${old}-${n}.png`))).toBe(false);
    expect((await manifest()).icons[1]!.src).toBe(`/logos/home-${r.stamp}-512.png`);
    s.db.exec("UPDATE settings SET value = 'https://img.example/new.png' WHERE key = 'site_logo_url'");
    expect((await manifest()).icons).toEqual([{ src: "https://img.example/new.png", sizes: "any", type: "image/png", purpose: "any" }]);
    // a missing file never ends up in the manifest
    s.db.exec("UPDATE settings SET value = '/logos/y.png' WHERE key = 'site_logo_url'");
    expect((await manifest()).icons[0]!.src).toBe(`/logos/home-${r.stamp}-192.png`);
    await Bun.file(join(s.dir, "logos", `home-${r.stamp}-180.png`)).delete();
    expect((await manifest()).icons).toEqual([{ src: "/logos/y.png", sizes: "any", type: "image/png", purpose: "any" }]);
  });

  test("from the logo needs a logo", async () => {
    s.db.exec("DELETE FROM settings WHERE key = 'site_logo_url'");
    expect((await save("logo")).reason).toStartWith("no_logo:");
  });

  test("「改回」: back to the automatic icon, the files removed, written down", async () => {
    const r = await save("upload");
    expect(r.ok).toBe(true);
    expect((await s.call("adminResetHomeIcons", { apiKey: OWNER_KEY })).reason).toBe("reset");
    expect(setting("home_icon_stamp")).toBeUndefined();
    expect(existsSync(join(s.dir, "logos", `home-${r.stamp}-512.png`))).toBe(false);
    expect((await manifest()).icons[0]!.src).toBe("/assets/home-icon-192.png");
    expect(audits("shop.home_icon_reset")).toBe(1);
    expect((await s.call("adminResetHomeIcons", { apiKey: OWNER_KEY })).reason).toBe("nothing");
  });

  test("「店里提示」: on unless the owner turns it off; the page gets the switch", async () => {
    const sf = async () => (await s.call("getStorefront", {})).settings as Record<string, string>;
    expect((await sf()).home_screen_tip).toBeUndefined(); // no row: the page reads it as on
    expect((await sf()).shop_off ?? "").not.toContain("home_screen");
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "home_screen_tip", value: "0" })).ok).toBe(true);
    expect((await sf()).home_screen_tip).toBe("0");
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "home_screen_tip", value: "2" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "home_icon_stamp", value: "123" })).ok).toBe(false); // only through the icon action
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "home_screen_tip", value: "1" })).ok).toBe(true);
  });

  test("a plan without the widget: the page is told (shop_off), new icons are refused, 「改回」 still works, the owner's switch is kept", async () => {
    const r = await save("upload");
    expect(r.ok).toBe(true);
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('home_screen_tip', '0')");
    const without = resolveWidgets("basic", [], {}, {}).filter((k) => k !== "home_screen");
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed(without) })).reason).toBe("applied");
    expect(((await s.call("getStorefront", {})).settings as Record<string, string>).shop_off).toContain("home_screen");
    expect((await save("upload")).reason).toStartWith("plan_locked:");
    expect((await s.call("adminResetHomeIcons", { apiKey: OWNER_KEY })).ok).toBe(true);
    expect(setting("home_screen_tip")).toBe("0"); // not flipped by the plan: back on the owner's choice when the widget returns
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed(resolveWidgets("basic", [], {}, {})) })).reason).toBe("applied");
    expect(((await s.call("getStorefront", {})).settings as Record<string, string>).shop_off ?? "").not.toContain("home_screen");
    expect((await save("upload")).ok).toBe(true);
  });
});

describe("aiqq.io (not a hosted shop)", () => {
  let s: TestServer;
  beforeAll(async () => { s = await startServer(); }, 60_000);
  afterAll(async () => { await s?.stop(); });
  test("no phone icons to make", async () => {
    expect((await s.call("adminSaveHomeIcons", { apiKey: OWNER_KEY, from: "upload", ...icons() })).reason).toStartWith("not_hosted:");
  });
});
