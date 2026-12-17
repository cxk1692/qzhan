// noreply@stargpt.org under 【AI基地】 (「noreply@stargpt.org 这个我们没在用了呀」). Now: one alert per change (the 总控台 mails
// it under Q站), aiqq.io sends nothing of its own for it, and whatever aiqq.io still mails goes out as 「Q站 <noreply@aiqq.io>」.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { senderAddress } from "../src/core/brand";
import { startServer, type TestServer } from "./helpers";

// example.org and the like are never sent to (undeliverableAddress); the fetch below catches every mail anyway
const BUYER = "buyer@mailbox-qz.net", OWNER_MAIL = "owner@mailbox-qz.net";
const ADDR = "0x7a16ff8270133f063aab6c9977183d9e72835428";
let s: TestServer;
let ctx: Ctx;
let actions: typeof import("../src/actions");
let engine: typeof import("../src/chain/engine");
const sent: { from: string; to: string[]; subject: string }[] = [];
const realFetch = globalThis.fetch;
const set = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);

beforeAll(async () => {
  delete process.env.PAY_RETURN_BASE; // aiqq.io itself
  s = await startServer({});
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  actions = await import("../src/actions");
  engine = await import("../src/chain/engine");
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === "https://api.resend.com/emails") {
      const b = JSON.parse(String(init!.body)) as { from: string; to: string[]; subject: string };
      sent.push({ from: b.from, to: b.to, subject: b.subject });
      return Response.json({ id: "m" });
    }
    return realFetch(input as string, init);
  }) as typeof fetch;
  // aiqq.io's mail instance as AI基地 left it: 八神 <noreply@stargpt.org>, live
  s.db.query("INSERT INTO email_instances (key, name, mode, provider_type, config_json, from_name, from_address, env_ref, daily_limit, status, last_test_ok, created_at) VALUES ('mail-live', '主站', 'live', 'api', ?, '八神', 'noreply@stargpt.org', '', 0, 'active', 1, ?)")
    .run(JSON.stringify({ resend_api_key: "re_test" }), Date.now());
  s.db.exec("UPDATE email_scenarios SET instance_key = 'mail-live', enabled = 1 WHERE event_key = 'receiving_account_change'");
  s.db.exec("DELETE FROM usdt_addresses");
  s.db.query("INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, activated_at) VALUES ('platform', 'bsc', ?, 'active', 0, ?, ?)").run(ADDR, Date.now(), Date.now());
}, 120_000);
afterAll(async () => {
  globalThis.fetch = realFetch;
  try { await s?.stop(); } catch { /* Windows may hold the temp db a moment */ }
});

describe("aiqq.io's own mails", () => {
  test("the From address: never stargpt.org on aiqq.io; a hosted shop keeps its own", () => {
    expect(senderAddress("noreply@stargpt.org")).toBe("noreply@aiqq.io");
    expect(senderAddress("Notice@AI.StarGPT.org")).toBe("noreply@aiqq.io");
    expect(senderAddress("")).toBe("noreply@aiqq.io");
    expect(senderAddress("notice@aiqq.io")).toBe("notice@aiqq.io");
    expect(senderAddress("a@notstargpt.org")).toBe("a@notstargpt.org");
    process.env.PAY_RETURN_BASE = "https://shop.example";
    try {
      expect(senderAddress("demo@qzhanxx.com")).toBe("demo@qzhanxx.com");
      expect(senderAddress("")).toBe("noreply@stargpt.org");
    } finally { delete process.env.PAY_RETURN_BASE; }
  });

  test("a customer mail goes out from noreply@aiqq.io, under Q站 once retail has stopped", async () => {
    set("retail_closed", "0");
    sent.length = 0;
    await actions.emitEmail(ctx, "receiving_account_change", BUYER, { summary: "x" }, "T-1");
    expect(sent.map((m) => m.from)).toEqual(["八神 <noreply@aiqq.io>"]);
    set("retail_closed", "1");
    sent.length = 0;
    await actions.emitEmail(ctx, "receiving_account_change", BUYER, { summary: "x" }, "T-2");
    expect(sent.map((m) => m.from)).toEqual(["Q站 <noreply@aiqq.io>"]);
    expect(sent[0]!.subject).not.toContain("AI基地");
  });
});

describe("a receiving-address change on aiqq.io after retail stopped", () => {
  test("one alert for the 总控台, naming the change; no mail of aiqq.io's own", async () => {
    set("retail_closed", "1");
    sent.length = 0;
    const t0 = Date.now() - 1;
    const logsBefore = (s.db.query("SELECT COUNT(*) n FROM email_logs").get() as { n: number }).n;
    const r = await engine.requestAddressChange(ctx, { owner: "platform", chains: ["bsc"], address: ADDR, action: "retire" }, { requestedBy: "owner:总控台", totpVerified: true, notify: [OWNER_MAIL] });
    expect(r.ok).toBe(true);
    expect(sent).toEqual([]);
    expect((s.db.query("SELECT COUNT(*) n FROM email_logs").get() as { n: number }).n).toBe(logsBefore);
    const relayed = s.db.query("SELECT kind, subject, body FROM qzhan_outbox WHERE created_at >= ?").all(t0) as { kind: string; subject: string; body: string }[];
    // and mails it to her, so it goes out when the change is asked for, not when it takes effect 24 h later
    expect(relayed.length).toBe(1);
    expect(relayed[0]!.kind).toBe("receiving_account_change");
    if (r.ok) expect(relayed[0]!.subject).toContain(r.id);
    expect(relayed[0]!.subject).toContain("停用");
    expect(relayed[0]!.subject).toContain("BSC");
    expect(relayed[0]!.body).toContain("生效时间");
    // the same change asked twice within the relay's 10-minute same-subject window: still one alert each
    const again = await engine.requestAddressChange(ctx, { owner: "platform", chains: ["bsc"], address: ADDR, action: "retire" }, { requestedBy: "owner:总控台", totpVerified: true, notify: [OWNER_MAIL] });
    expect(again.ok).toBe(true);
    expect((s.db.query("SELECT COUNT(*) n FROM qzhan_outbox WHERE created_at >= ?").get(t0) as { n: number }).n).toBe(2);
    // revoke them again so the address stays as it was
    const { revokeChange } = await import("../src/core/delayed_change");
    for (const x of [r, again]) if (x.ok) expect(revokeChange(ctx, x.id, "test", "test")).toBe(true);
  });

  test("on a shop that still sells, the change is still mailed to the addresses given", async () => {
    set("retail_closed", "0");
    sent.length = 0;
    const r = await engine.requestAddressChange(ctx, { owner: "platform", chains: ["bsc"], address: ADDR, action: "retire" }, { requestedBy: "owner", totpVerified: true, notify: [OWNER_MAIL] });
    expect(r.ok).toBe(true);
    expect(sent.filter((m) => m.to.includes(OWNER_MAIL)).length).toBe(1);
  });
});
