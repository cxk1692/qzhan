// Hardening after the 2026-10-23 incident: one IP sent ~2700 card applications (开卡申请) and
// agent applications (合作申请) straight to the server. Covered here:
//   1. /actions refuses malformed bodies / args with 400 (never 500); a broken Host header is a 400
//   2. card applications, card recharges and agent applications: Turnstile when a secret is set,
//      per-IP and site-wide limits per hour (the site-wide one alerts), field checks, and a
//      duplicate-proof check that holds when two identical proofs arrive at once; nothing is
//      approved or paid without the owner
//   4. applicant input is plain text in the admin pages and escaped in emails
import { afterAll, beforeAll, expect, test } from "bun:test";
import net from "node:net";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";
import { checkEmail, checkField, checkProof, printable } from "../src/input_text";
import { renderMailHtml } from "../src/email_layout";
import { sanitizeRichHtml } from "../src/rich_html";

const KEY = Buffer.alloc(32, 11).toString("base64");
let s: TestServer;
let plat = "";
let ipSeq = 10;
const freshIp = () => `198.51.100.${ipSeq++}`;
let proofSeq = 0;
const proof = () => `20261023220014${String(Date.now()).slice(-8)}${String(proofSeq++).padStart(6, "0")}`;

beforeAll(async () => {
  s = await startServer({ SA_ENCRYPTION_KEY: KEY });
  plat = (s.db.query("SELECT value FROM settings WHERE key = 'current_card_platform'").get() as any)?.value ?? "platform-a";
  s.db.query("UPDATE card_platforms SET recharge_min_cny = 0, issue_channel = 'api', fund_channel = 'api', instance_key = '' WHERE key = ?").run(plat);
}, 120_000);
afterAll(async () => { await s?.stop(); });

const post = (body: string, headers: Record<string, string> = {}) =>
  fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
async function callIp(ip: string, action: string, args: Record<string, unknown>): Promise<any> {
  const res = await post(JSON.stringify({ action, args }), { "x-real-ip": ip });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const cardArgs = (over: Record<string, unknown> = {}) => {
  const email = uniqueEmail();
  return { holderName: "ZHANG SAN", idNumber: "110101199001011234", phone: "13800000000", email, emailConfirm: email, firstTopupUsd: 10, paymentMethod: "alipay", paymentName: "支付宝", paymentProof: proof(), ...over };
};
const agentArgs = (over: Record<string, unknown> = {}) => {
  const email = uniqueEmail();
  return { applicantName: "李四", email, emailConfirm: email, contact: "@lisi", contactType: "twitter", channelText: "推特 2 万粉丝，主要发 AI 工具教程", agreementAccepted: true, thresholdAnswer: "accept", ...over };
};
const setSetting = (key: string, value: string) => s.db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, value);
const delSetting = (key: string) => s.db.query("DELETE FROM settings WHERE key = ?").run(key);

// ---------------------------------------------------------------------------
// 1. dispatch
// ---------------------------------------------------------------------------
test("malformed bodies, actions and args get 400 invalid_input, never 500", async () => {
  const bodies = [
    "null", "\"text\"", "42", "[]", "[{\"action\":\"getStorefront\"}]", "true",
    JSON.stringify({}), JSON.stringify({ action: 5 }), JSON.stringify({ action: null }), JSON.stringify({ action: ["applyForCard"] }), JSON.stringify({ action: "" }),
    JSON.stringify({ action: "applyForCard", args: "x" }), JSON.stringify({ action: "applyForCard", args: 7 }), JSON.stringify({ action: "applyForCard", args: [] }),
    JSON.stringify({ action: "applyForCard", args: true }), JSON.stringify({ action: "submitAgentApplication", args: "a" }),
  ];
  for (const b of bodies) {
    const res = await post(b, { authorization: "Bearer test" });
    expect(res.status, b).toBe(400);
    expect(((await res.json()) as any).error, b).toBe("invalid_input");
  }
  // a body that is not JSON keeps its own answer; args: null still means "no args"
  expect((await post("{not json")).status).toBe(400);
  const ok = await post(JSON.stringify({ action: "getStorefront", args: null }));
  expect(ok.status).toBe(200);
  // a valid call still works, and a key in the Authorization header still reaches it
  const st = await post(JSON.stringify({ action: "getStorefront", args: {} }), { authorization: "Bearer whatever" });
  expect(st.status).toBe(200);
});

test("a broken Host header is a 400, not 'Invalid URL'", async () => {
  const port = Number(new URL(s.url).port);
  const send = (host: string) => new Promise<string>((resolve) => {
    const c = net.connect(port, "127.0.0.1", () => c.write(`POST /actions HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`));
    let d = "";
    c.on("data", (b) => { d += b; });
    c.on("end", () => resolve(d));
    c.on("error", () => resolve(d));
    setTimeout(() => { c.destroy(); resolve(d); }, 3000);
  });
  for (const host of ["a:99999", "[::1", "%zz", "192.0.2.4:abc"]) {
    const answer = await send(host);
    expect(answer.split("\r\n")[0], host).toContain(" 400");
    expect(answer).not.toContain("Invalid URL");
  }
});

// ---------------------------------------------------------------------------
// 2. field checks
// ---------------------------------------------------------------------------
test("proof format: real formats pass, noise is refused", () => {
  for (const ok of ["2026102322001400001234567890", `0x${"ab".repeat(32)}`, "cd".repeat(32), "https://example.com/pay?id=1&x=y", "支付宝 2026102322001400001234567890", "  T2026-ABCDEF  "]) {
    expect(checkProof(ok).ok, ok).toBe(true);
  }
  expect(checkProof("  T2026-ABCDEF  ")).toEqual({ ok: true, value: "T2026-ABCDEF" });
  const bad: [string, string][] = [
    ["a", "proof_too_short"], ["", "proof_required"], ["x".repeat(501), "proof_too_long"],
    ["abc‮def123", "proof_invalid"], ["abc​def123", "proof_invalid"], ["abcdef123", "proof_invalid"],
    ["abc\u{1f600}def123", "proof_invalid"], ["abc\u0007def123", "proof_invalid"], ["abc\ndef123", "proof_invalid"], ["abc\u{e0041}def123", "proof_invalid"],
  ];
  for (const [v, code] of bad) {
    const r = checkProof(v);
    expect(r.ok, JSON.stringify(v)).toBe(false);
    if (!r.ok) expect(r.reason).toStartWith(`${code}:`);
  }
});

test("names, contacts, free text and emails: lengths and printable characters", () => {
  expect(checkField("A".repeat(61), "名字", { max: 60 }).ok).toBe(false);
  expect(checkField("A".repeat(60), "名字", { max: 60 }).ok).toBe(true);
  expect(checkField("张‮三", "名字", { max: 60 }).ok).toBe(false);
  expect(checkField("\u{20bb7}野家", "名字", { max: 60 }).ok).toBe(true); // a rare CJK name character outside the basic plane
  expect(checkField("A\u{1f600}", "名字", { max: 60 }).ok).toBe(false);
  expect(printable("推特 👋🏽 👨‍👩‍👧\n第二行", "text")).toBe(true);
  expect(printable("推特\u{f0000}", "text")).toBe(false);
  expect(checkEmail("a@b.com").ok).toBe(true); // valid format; the limits catch volume
  for (const bad of ["a@b", "a b@c.com", "a@b.c", "<a@b.com>", `${"a".repeat(250)}@b.com`, "a‮@b.com"]) expect(checkEmail(bad).ok, bad).toBe(false);
});

test("the actions refuse bad fields in-band with a Chinese reason, before anything is stored", async () => {
  const ip = freshIp();
  const before = (s.db.query("SELECT COUNT(*) n FROM card_applications").get() as any).n;
  expect((await callIp(ip, "applyForCard", cardArgs({ paymentProof: "a" }))).reason).toStartWith("proof_too_short:");
  expect((await callIp(ip, "applyForCard", cardArgs({ paymentProof: "conv739‮-race" }))).reason).toStartWith("proof_invalid:");
  expect((await callIp(ip, "applyForCard", cardArgs({ holderName: "A".repeat(101) }))).reason).toStartWith("field_too_long:");
  expect((await callIp(ip, "applyForCard", cardArgs({ holderName: "ZHANG\u0000SAN" }))).reason).toStartWith("field_invalid:");
  expect((await callIp(ip, "applyForCard", cardArgs({ kycValues: { address: "x".repeat(301) } }))).reason).toStartWith("field_too_long:");
  expect((s.db.query("SELECT COUNT(*) n FROM card_applications").get() as any).n).toBe(before);
  expect((await callIp(ip, "submitAgentApplication", agentArgs({ applicantName: "A".repeat(61) }))).reason).toStartWith("field_too_long:");
  expect((await callIp(ip, "submitAgentApplication", agentArgs({ channelText: "推广" }))).reason).toStartWith("field_invalid:");
  expect((await callIp(ip, "submitAgentApplication", agentArgs({ contact: "c".repeat(101) }))).reason).toStartWith("field_too_long:");
  expect((await callIp(ip, "rechargeCard", { cardNumber: "4111222233334444", email: "r@example.com", amountCny: 100, paymentMethod: "alipay", paymentName: "支付宝", paymentProof: "a" })).reason).toStartWith("proof_too_short:");
  // refused fields never used up the IP's quota: this IP can still apply
  const ok = await callIp(ip, "applyForCard", cardArgs());
  expect(ok.ok).toBe(true);
});

// ---------------------------------------------------------------------------
// 2. limits
// ---------------------------------------------------------------------------
test("per IP: 3 card applications and 2 partner applications an hour; other IPs are not affected", async () => {
  const ip = freshIp();
  for (let i = 0; i < 3; i++) expect((await callIp(ip, "applyForCard", cardArgs())).ok).toBe(true);
  const fourth = await callIp(ip, "applyForCard", cardArgs());
  expect(fourth.ok).toBe(false);
  expect(fourth.reason).toStartWith("rate_limited:");
  expect((await callIp(freshIp(), "applyForCard", cardArgs())).ok).toBe(true);

  const ip2 = freshIp();
  for (let i = 0; i < 2; i++) expect((await callIp(ip2, "submitAgentApplication", agentArgs())).ok).toBe(true);
  const third = await callIp(ip2, "submitAgentApplication", agentArgs());
  expect(third.reason).toStartWith("rate_limited:");
  // one audit row for the IP, however often it is refused
  await callIp(ip2, "submitAgentApplication", agentArgs());
  expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'agent_apply.ip_limited' AND target = ?").get(ip2) as any).n).toBe(1);
});

test("the per-IP limits are settings", async () => {
  expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "card_apply_ip_per_hour", value: "0" })).reason).toStartWith("setting_invalid");
  expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "card_apply_ip_per_hour", value: "1" })).ok).toBe(true);
  const ip = freshIp();
  expect((await callIp(ip, "applyForCard", cardArgs())).ok).toBe(true);
  expect((await callIp(ip, "applyForCard", cardArgs())).reason).toStartWith("rate_limited:");
  expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "card_apply_ip_per_hour", value: "3" })).ok).toBe(true);
});

test("site-wide cap per hour: refused once reached, and the owner is alerted", async () => {
  const recent = (s.db.query("SELECT COUNT(*) n FROM agent_applications WHERE created_at >= ?").get(Date.now() - 3600_000) as any).n;
  setSetting("agent_apply_global_per_hour", String(recent + 1));
  expect((await callIp(freshIp(), "submitAgentApplication", agentArgs())).ok).toBe(true);
  const capped = await callIp(freshIp(), "submitAgentApplication", agentArgs());
  expect(capped.ok).toBe(false);
  expect(capped.reason).toStartWith("busy:");
  expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'agent_apply.global_capped'").get() as any).n).toBeGreaterThan(0);
  for (let i = 0; i < 50 && !s.db.query("SELECT 1 FROM alert_throttle WHERE kind = 'apply_cap_agent_apply'").get(); i++) await Bun.sleep(50);
  expect(s.db.query("SELECT kind FROM alert_throttle WHERE kind = 'apply_cap_agent_apply'").get()).toBeTruthy();
  delSetting("agent_apply_global_per_hour");
});

// ---------------------------------------------------------------------------
// 2. Turnstile
// ---------------------------------------------------------------------------
test("with a Turnstile secret configured, all three need a token", async () => {
  setSetting("turnstile_secret_key", "test-secret-not-real");
  try {
    const ip = freshIp();
    expect((await callIp(ip, "applyForCard", cardArgs())).reason).toBe("turnstile_failed: 请完成人机验证");
    expect((await callIp(ip, "rechargeCard", { cardNumber: "4111222233334444", email: "r@example.com", amountCny: 100, paymentMethod: "alipay", paymentName: "支付宝", paymentProof: proof() })).reason).toBe("turnstile_failed: 请完成人机验证");
    expect((await callIp(ip, "submitAgentApplication", agentArgs())).reason).toBe("turnstile_failed: 请完成人机验证");
  } finally {
    delSetting("turnstile_secret_key");
  }
});

// ---------------------------------------------------------------------------
// 2. duplicate proofs, at the same moment
// ---------------------------------------------------------------------------
test("two identical proofs sent at once: only one card application is stored", async () => {
  for (let round = 0; round < 3; round++) {
    const p = `conv739-race-${Date.now()}-${round}`;
    const [a, b] = await Promise.all([callIp(freshIp(), "applyForCard", cardArgs({ paymentProof: p })), callIp(freshIp(), "applyForCard", cardArgs({ paymentProof: p }))]);
    expect([a.ok, b.ok].filter(Boolean).length).toBe(1);
    expect([a, b].find((x) => !x.ok)!.reason).toStartWith("proof_already_used:");
    expect((s.db.query("SELECT COUNT(*) n FROM card_applications WHERE payment_proof = ?").get(p) as any).n).toBe(1);
  }
});

test("two identical proofs sent at once: only one card recharge is stored; a proof used for a card application cannot be reused", async () => {
  const t = Date.now();
  s.db.query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, first_topup_usd, status, payment_status, fulfillment_status, platform_key, created_at, updated_at) VALUES ('HARD-1', 'WANG WU', 'w@example.com', ?, '10', '已支付', '已确认', '待人工', ?, ?, ?)").run(await Bun.password.hash("G1"), plat, t, t);
  expect((await s.call("adminManualIssueCard", { apiKey: OWNER_KEY, applicationId: "HARD-1", cardNumber: "4222333344446666", expiry: "12/29", cvv: "123", secondConfirm: true })).ok).toBe(true);
  const rc = (p: string) => callIp(freshIp(), "rechargeCard", { cardNumber: "4222333344446666", email: "r@example.com", amountCny: 100, paymentMethod: "alipay", paymentName: "支付宝", paymentProof: p });
  const p = `conv739-race-rc-${Date.now()}`;
  const [a, b] = await Promise.all([rc(p), rc(p)]);
  expect([a.ok, b.ok].filter(Boolean).length).toBe(1);
  expect((s.db.query("SELECT COUNT(*) n FROM card_recharges WHERE payment_proof = ?").get(p) as any).n).toBe(1);
  // across kinds, case-insensitive
  const used = (s.db.query("SELECT payment_proof p FROM card_applications WHERE payment_proof LIKE 'conv739-race-%' LIMIT 1").get() as any).p as string;
  expect((await rc(used.toUpperCase())).reason).toStartWith("proof_already_used:");
});

test("two identical partner applications at once: one pending application", async () => {
  const email = uniqueEmail();
  const args = agentArgs({ email, emailConfirm: email });
  const [a, b] = await Promise.all([callIp(freshIp(), "submitAgentApplication", args), callIp(freshIp(), "submitAgentApplication", args)]);
  expect([a.ok, b.ok].filter(Boolean).length).toBe(1);
  expect([a, b].find((x) => !x.ok)!.reason).toBe("duplicate_pending");
  expect((s.db.query("SELECT COUNT(*) n FROM agent_applications WHERE email = ?").get(email) as any).n).toBe(1);
});

// ---------------------------------------------------------------------------
// 2. nothing approves itself
// ---------------------------------------------------------------------------
test("applications wait for the owner: nothing is paid, issued or approved on its own", async () => {
  const app = await callIp(freshIp(), "applyForCard", cardArgs({ paymentMethod: "usdt", paymentName: "USDT", paymentProof: `0x${"ef".repeat(32)}` }));
  expect(app.ok).toBe(true);
  expect(app.status).toBe("已提交");
  await Bun.sleep(500);
  const row = s.db.query("SELECT status, payment_status ps, fulfillment_status fs, card_last4 l FROM card_applications WHERE id = ?").get(app.applicationId) as any;
  expect(row).toEqual({ status: "已提交", ps: "待核验", fs: "排队", l: null });
  // confirming needs an admin key
  const confirm = await callIp(freshIp(), "confirmCardApplicationPaid", { applicationId: app.applicationId, source: "patrol" });
  expect(confirm.ok).toBe(false);
  const ag = await callIp(freshIp(), "submitAgentApplication", agentArgs());
  expect((s.db.query("SELECT status, approved_agent_id a FROM agent_applications WHERE id = ?").get(ag.applicationId) as any)).toEqual({ status: "pending", a: null });
});

// ---------------------------------------------------------------------------
// 4. plain text in the admin, escaped in emails
// ---------------------------------------------------------------------------
test("applicant input is never rendered as HTML in the admin pages, and is escaped in emails", async () => {
  const webSrc = join(import.meta.dir, "../../web/src");
  for (const f of readdirSync(webSrc).filter((n) => /\.tsx?$/.test(n))) {
    const text = readFileSync(join(webSrc, f), "utf8");
    if (f === "RichEditor.tsx") {
      // foundation merge, one narrow checked exception: the rich-content editor (商品详情, admin-written text,
      // never applicant input) edits HTML in place. Every write to innerHTML must go through its inert cleaner
      // (reads like `x = el.innerHTML` are fine); none of the other HTML sinks may appear at all.
      expect(/dangerouslySetInnerHTML|outerHTML\s*=|insertAdjacentHTML/.test(text), f).toBe(false);
      expect(/function inertClean\(/.test(text), "RichEditor.tsx defines inertClean").toBe(true);
      const writes = [...text.matchAll(/\.innerHTML\s*=(?!=)[^;\n]*/g)].map((m) => m[0]);
      expect(writes.length).toBeGreaterThan(0);
      for (const w of writes) expect(w, "RichEditor.tsx innerHTML write").toMatch(/^\.innerHTML = inertClean\(/);
      continue;
    }
    expect(/dangerouslySetInnerHTML|\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML/.test(text), f).toBe(false);
  }
  // what the editor hands back is only ever stored after the server's allow-list sanitizer (adminSaveRichDoc), and
  // the storefront renders rich descriptions as React nodes from that sanitized HTML (rich.tsx, no HTML sink)
  const richServer = readFileSync(join(import.meta.dir, "../src/modules/rich_content.ts"), "utf8");
  const saveDoc = richServer.match(/adminSaveRichDoc: defineAction\([\s\S]*?\n  }\),\n/)?.[0] ?? "";
  expect(saveDoc).toContain("sanitizeRichHtml(args.htmlZh");
  expect(saveDoc).toContain("sanitizeRichHtml(args.htmlEn");
  const payload = `<p onclick="x()">说明<script>alert(1)</script></p><img src=x onerror=alert(1)><a href="javascript:alert(1)">链接</a>`;
  const cleaned = sanitizeRichHtml(payload);
  expect(cleaned).not.toMatch(/script|onerror|onclick|javascript:/i);
  expect(cleaned).toContain("说明");
  const richWeb = readFileSync(join(webSrc, "rich.tsx"), "utf8");
  expect(richWeb).toContain("export function ProductRichContent");
  expect(readFileSync(join(webSrc, "RichStore.tsx"), "utf8")).toContain("<ProductRichContent html={html} />");
  const html = renderMailHtml({ subject: "<b>s</b>", preheader: "", chip: "", title: "你好 <script>alert(1)</script>", intro: "名字：<img src=x onerror=alert(1)>", rows: [["申请人", "\"><svg onload=alert(1)>"]] }, { brand: "AI基地", footer: "", lang: "zh" });
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img src=x");
  expect(html).not.toContain("<svg onload");
  expect(html).toContain("&lt;script&gt;");
  // an applicant name with markup is stored as typed and comes back as plain text
  const ag = await callIp(freshIp(), "submitAgentApplication", agentArgs({ applicantName: "<b>bold</b>" }));
  expect(ag.ok).toBe(true);
  const list = await s.call("adminListAgentApplications", { apiKey: OWNER_KEY, limit: 200 });
  expect((list.applications ?? list.rows ?? []).some((r: any) => r.applicantName === "<b>bold</b>")).toBe(true);
});
