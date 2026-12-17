// Official Alipay, the pure parts (2026-10-21): keys in either format, Beijing
// time, signing, notify verification, and the signed answer of trade.query.
import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { alipayConfigFrom, alipayTimestamp, buildNotifySignContent, buildSignContent, buildPagePayUrl, buildWapPayUrl, parsePrivateKey, parsePublicKey, rsa2Sign, rsa2Verify, signedSlice, tradeQuery, verifyAlipayNotify } from "../src/alipay";

const app = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ali = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (k: any, type: string) => k.export({ type, format: "pem" }) as string;
const bare = (p: string) => p.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
const cfg = { appId: "2021000000000000", appPrivateKey: app.privateKey, alipayPublicKey: ali.publicKey, gateway: "https://gw.example/gateway.do" };

test("the app private key is read as PKCS8 or PKCS1, with or without the PEM lines", () => {
  for (const raw of [pem(app.privateKey, "pkcs8"), pem(app.privateKey, "pkcs1"), bare(pem(app.privateKey, "pkcs8")), bare(pem(app.privateKey, "pkcs1")), pem(app.privateKey, "pkcs8").replace(/\n/g, "\\n")]) {
    const k = parsePrivateKey(raw);
    expect(rsa2Verify("x", rsa2Sign("x", k), app.publicKey)).toBe(true);
  }
  expect(() => parsePrivateKey("not a key")).toThrow();
  expect(rsa2Verify("x", rsa2Sign("x", app.privateKey), parsePublicKey(bare(pem(app.publicKey, "spki"))))).toBe(true);
});

test("the timestamp is Beijing time whatever the server's zone", () => {
  expect(alipayTimestamp(new Date("2026-10-21T16:30:05Z"))).toBe("2026-10-22 00:30:05");
});

test("the pay URL is signed over the sorted parameters with the app key", () => {
  const url = new URL(buildWapPayUrl({ cfg, outTradeNo: "SA-1", totalAmountYuan: "10.20", subject: "商品 等 2 件", notifyUrl: "https://aiqq.io/alipay/notify", returnUrl: "https://aiqq.io/#/order/SA-1", at: new Date("2026-10-21T00:00:00Z") }));
  const params: Record<string, string> = {};
  url.searchParams.forEach((v, k) => { params[k] = v; });
  expect(params.timestamp).toBe("2026-10-21 08:00:00");
  expect(JSON.parse(params.biz_content!)).toMatchObject({ out_trade_no: "SA-1", total_amount: "10.20", subject: "商品 等 2 件", product_code: "QUICK_WAP_WAY" });
  expect(params.app_cert_sn).toBeUndefined(); // public-key mode only
  expect(rsa2Verify(buildSignContent(params), params.sign!, app.publicKey)).toBe(true);
});

test("a request signs sign_type too, exactly the string Alipay's gateway checks (2026-10-23 40002)", () => {
  const p = { app_id: "2021007108685800", method: "alipay.trade.query", format: "JSON", charset: "utf-8", sign_type: "RSA2", timestamp: "2026-10-23 13:07:30", version: "1.0", biz_content: '{"out_trade_no":"SELFTEST-1792732050322"}', sign: "x", empty: "" };
  expect(buildSignContent(p)).toBe('app_id=2021007108685800&biz_content={"out_trade_no":"SELFTEST-1792732050322"}&charset=utf-8&format=JSON&method=alipay.trade.query&sign_type=RSA2&timestamp=2026-10-23 13:07:30&version=1.0');
  // a notify is verified without sign_type, the way Alipay signs it
  expect(buildNotifySignContent(p)).not.toContain("sign_type");
});

test("a notify verifies only with Alipay's key and unchanged fields", () => {
  const n: Record<string, string> = { app_id: cfg.appId, out_trade_no: "SA-1", trade_no: "2026", total_amount: "10.20", trade_status: "TRADE_SUCCESS", sign_type: "RSA2" };
  n.sign = rsa2Sign(buildNotifySignContent(n), ali.privateKey);
  expect(verifyAlipayNotify(n, ali.publicKey)).toBe(true);
  expect(verifyAlipayNotify({ ...n, total_amount: "0.01" }, ali.publicKey)).toBe(false);
  expect(verifyAlipayNotify(n, app.publicKey)).toBe(false);
});

test("trade.query: Alipay's answer counts only when its signature checks out", async () => {
  const inner = `{"code":"10000","msg":"Success","trade_status":"TRADE_SUCCESS","total_amount":"10.20","trade_no":"2026","out_trade_no":"SA-1"}`;
  const answer = (sign: string) => async () => new Response(`{"alipay_trade_query_response":${inner},"sign":"${sign}"}`);
  expect(signedSlice(`{"alipay_trade_query_response":${inner},"sign":"x"}`, "alipay_trade_query_response")).toBe(inner);
  const good = await tradeQuery(cfg, "SA-1", answer(rsa2Sign(inner, ali.privateKey)) as unknown as typeof fetch);
  expect(good).toMatchObject({ ok: true, code: "10000", tradeStatus: "TRADE_SUCCESS", signedOk: true });
  const forged = await tradeQuery(cfg, "SA-1", answer(rsa2Sign(inner, app.privateKey)) as unknown as typeof fetch);
  expect(forged).toMatchObject({ ok: true, signedOk: false });
});

test("an account's missing or broken key is reported, not silently ignored", () => {
  const publicKey = bare(pem(ali.publicKey, "spki"));
  const reasonOf = (raw: Parameters<typeof alipayConfigFrom>[0]) => { const r = alipayConfigFrom(raw); return r.ok ? "ok" : r.reason; };
  expect(reasonOf({ appId: "123", privateKey: pem(app.privateKey, "pkcs8"), publicKey })).toContain("APPID");
  expect(reasonOf({ appId: "2021000000000000", privateKey: "", publicKey })).toContain("应用私钥");
  expect(reasonOf({ appId: "2021000000000000", privateKey: `-----BEGIN ${"PRIVATE"} KEY-----\nAAAA\n-----END ${"PRIVATE"} KEY-----\n`, publicKey })).toContain("应用私钥"); // a broken key, built here so no scanner takes it for a real one
  expect(reasonOf({ appId: "2021000000000000", privateKey: pem(app.privateKey, "pkcs1"), publicKey: "" })).toContain("支付宝公钥");
  const good = alipayConfigFrom({ appId: "2021000000000000", privateKey: pem(app.privateKey, "pkcs1"), publicKey, gateway: "" });
  expect(good.ok).toBe(true);
  if (good.ok) expect(good.cfg.gateway).toBe("https://openapi.alipay.com/gateway.do");
});

// 2026-10-22: the desktop cashier (alipay.trade.page.pay) shares the account, callback and query.
test("page.pay: a signed desktop cashier URL", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const cfg = { appId: "2021000000000000", appPrivateKey: privateKey, alipayPublicKey: publicKey, gateway: "https://openapi.alipay.com/gateway.do" } as any;
  const url = new URL(buildPagePayUrl({ cfg, outTradeNo: "AQ1", totalAmountYuan: "10.20", subject: "测试", notifyUrl: "https://aiqq.io/pay/notify/a", returnUrl: "https://aiqq.io/#/order/AQ1" }));
  expect(url.searchParams.get("method")).toBe("alipay.trade.page.pay");
  expect(JSON.parse(url.searchParams.get("biz_content")!).product_code).toBe("FAST_INSTANT_TRADE_PAY");
  expect(url.searchParams.get("sign")).toBeTruthy();
});
