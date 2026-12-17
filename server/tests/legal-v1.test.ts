// Legal documents v1 and versions:
// the five texts imported as v1, checkout consent recorded per version, versions published from the back office
// (owner only, step-up from a session, future effective dates switch by themselves, old consents keep pointing at
// the old version), partners accepting the agent agreement (first time and after a major change), maintenance.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";
import { totpCode } from "../src/totp";
import { beijingDate, beijingMidnight, legalMarkdownProblem, outdatedDocs, pendingOf, pickCurrent } from "../src/legal_store";
import { NEW_ADDRESS, NEW_COMPANY } from "../src/core/main_operator";

let s: TestServer;
const AGENT_KEY = "legal-agent-secret-0001";
const AGENT_EMAIL = "legal-agent@example.com";
const WH_KEY = "wh_legal_key_for_tests_0001";
const OWNER_PW = "owner-password-legal-1";
let agentId = 0;
let wholesalerId = 0;
const V = { terms: "1", refund: "1", privacy: "1" };
const DAY = 86_400_000;

beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE settings SET value = '1' WHERE key IN ('legal_consent_required', 'legal_partner_accept_required')");
  s.db.exec("UPDATE specs SET inventory_mode = 'unlimited'");
  agentId = Number(s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at) VALUES ('法律合作伙伴', '', ?, '771', 'approved', ?, ?)").run(AGENT_EMAIL, await Bun.password.hash(AGENT_KEY), Date.now()).lastInsertRowid);
  wholesalerId = Number(s.db.query("INSERT INTO wholesalers (name, contact, api_key, api_key_hash, created_at, updated_at) VALUES ('法律批发', 'wh-legal@example.com', ?, '', ?, ?)").run(WH_KEY, Date.now(), Date.now()).lastInsertRowid);
}, 180_000);
afterAll(async () => { await s?.stop(); });

const order = (extra: Record<string, unknown> = {}) => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}`, ...extra });
const consentsOf = (type: string, id: string) => s.db.query("SELECT doc_type, version FROM legal_consents WHERE subject_type = ? AND subject_id = ? ORDER BY doc_type").all(type, id) as { doc_type: string; version: number }[];
const tomorrow = () => beijingDate(Date.now() + DAY);
const today = () => beijingDate(Date.now());

describe("rules (no server)", () => {
  test("the version in force is the highest published one whose day has come; before v1 starts, v1", () => {
    const t0 = beijingMidnight("2026-10-24")!;
    const rows = [
      { version: 1, effectiveAt: t0, publishedAt: 1 },
      { version: 2, effectiveAt: t0 + 10 * DAY, publishedAt: 2 },
      { version: 3, effectiveAt: t0 + 5 * DAY, publishedAt: 3 },
    ];
    expect(pickCurrent(rows, t0 - 1)!.version).toBe(1);
    expect(pickCurrent(rows, t0 + DAY)!.version).toBe(1);
    expect(pendingOf(rows, t0 + DAY).map((r) => r.version)).toEqual([2, 3]);
    expect(pickCurrent(rows, t0 + 5 * DAY)!.version).toBe(3);
    // v3 was published after v2: once both are in force the newer publication wins
    expect(pickCurrent(rows, t0 + 11 * DAY)!.version).toBe(3);
    expect(pickCurrent([{ version: 1, effectiveAt: 0, publishedAt: null }], t0)).toBeNull();
  });

  test("effective dates are Beijing midnight; the editor allows text, headings, lists, tables and safe links only", () => {
    expect(new Date(beijingMidnight("2026-10-24")!).toISOString()).toBe("2026-10-23T16:00:00.000Z");
    expect(beijingMidnight("2026-02-30")).toBeNull();
    expect(legalMarkdownProblem("### 1. 标题\n- 一项\n| a | b |\n|---|---|\n| 1 | 2 |\n[条款](/legal/terms) [mail](mailto:support@aiqq.io) **粗**")).toBe("");
    expect(legalMarkdownProblem("hi <script>alert(1)</script>")).not.toBe("");
    expect(legalMarkdownProblem("![x](https://e.com/a.png)")).not.toBe("");
    expect(legalMarkdownProblem("[x](javascript:alert(1))")).not.toBe("");
    expect(legalMarkdownProblem("```\ncode\n```")).not.toBe("");
  });

  test("a page that showed an older version is sent back; old date labels are not", () => {
    const cur = { terms: 2, privacy: 1, refund: 1, agent: 1, referral: 1 };
    expect(outdatedDocs({ terms: "1", refund: "1", privacy: "1" }, cur)).toEqual(["terms"]);
    expect(outdatedDocs({ terms: "v2", refund: "1", privacy: "1" }, cur)).toEqual([]);
    expect(outdatedDocs({ terms: "2026-10-24" }, cur)).toEqual([]);
  });
});

describe("v1 import", () => {
  test("the five documents are v1, effective 2026-10-24 Beijing time, without the drafting note", async () => {
    const rows = s.db.query("SELECT doc_type, version, effective_at, body_zh_md, body_en_md, published_at FROM legal_documents ORDER BY doc_type").all() as any[];
    expect(rows.map((r) => r.doc_type)).toEqual(["agent", "privacy", "referral", "refund", "terms"]);
    for (const r of rows) {
      expect(r.version).toBe(1);
      expect(r.effective_at).toBe(beijingMidnight("2026-10-24"));
      expect(r.published_at).toBeGreaterThan(0);
      expect(r.body_zh_md).not.toContain("草案");
      expect(r.body_en_md).not.toMatch(/Draft v0|not legal advice/i);
      expect(r.body_zh_md).not.toContain("## English Version");
      expect(r.body_en_md).toMatch(/^[\s\S]*###/);
    }
    const terms = await s.call("getLegalDocument", { doc: "terms" });
    expect(terms).toMatchObject({ ok: true, version: 1, effectiveDate: "2026-10-24", state: "current" });
    expect(terms.bodyZh).toContain("怀俄明");
    expect(terms.bodyEn).toContain("English version prevails");
    // the agent agreement already carries the v0.2 sentence (tiers open as announced in the back office)
    expect((await s.call("getLegalDocument", { doc: "agent" })).bodyZh).toContain("以后台通知为准");
    expect((await s.call("getLegalVersions", {})).versions).toMatchObject({ terms: 1, privacy: 1, refund: 1, agent: 1, referral: 1 });
  });

  test("starry's decisions: privacy@aiqq.io, the AI answers 退款规则 / 交付时间 / 公司信息 point at /legal/refund", async () => {
    const st = await s.call("getStorefront", {});
    expect(st.settings.privacy_email).toBe("privacy@aiqq.io");
    const faq = s.db.query("SELECT question, answer FROM ai_faq").all() as { question: string; answer: string }[];
    for (const q of ["退款规则", "交付时间", "公司信息"]) expect(faq.find((f) => f.question === q)?.answer).toContain("/legal/");
    expect(faq.find((f) => f.question === "退款规则")!.answer).toContain("24 小时");
    expect(faq.find((f) => f.question === "交付时间")!.answer).toContain("72 小时");
    expect(faq.find((f) => f.question === "能退款吗？")!.answer).toContain("/legal/refund");
    expect(faq.find((f) => f.question === "付款后多久发货？")!.answer).not.toContain("3 小时");
  });

  test("versions and consents are append-only", () => {
    expect(() => s.db.exec("UPDATE legal_documents SET body_zh_md = 'x' WHERE doc_type = 'terms'")).toThrow(/append-only/);
    expect(() => s.db.exec("DELETE FROM legal_documents WHERE doc_type = 'terms'")).toThrow(/append-only/);
  });
});

describe("checkout consent", () => {
  let firstOrder = "";
  test("no tick → refused by the server; ticked without versions → refused too", async () => {
    const no = await order();
    expect(no.ok).toBe(false);
    expect(no.reason).toStartWith("legal_required");
    const noVersions = await order({ legal: { agreed: true, versions: {} } });
    expect(noVersions.ok).toBe(false);
    expect(noVersions.reason).toStartWith("legal_required");
    const cart = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 1, fields: {} }], paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
    expect(cart.ok).toBe(false);
    expect(cart.reason).toStartWith("legal_required");
  }, 120_000);

  test("ticked → the order keeps its columns and legal_consents has terms / refund / privacy v1", async () => {
    const yes = await order({ legal: { agreed: true, versions: V } });
    expect(yes.ok).toBe(true);
    firstOrder = yes.order.id;
    expect(consentsOf("order", firstOrder)).toEqual([{ doc_type: "privacy", version: 1 }, { doc_type: "refund", version: 1 }, { doc_type: "terms", version: 1 }]);
    const row = s.db.query("SELECT legal_agreed_at a, legal_versions v FROM orders WHERE id = ?").get(firstOrder) as any;
    expect(row.a).toBeGreaterThan(0);
    expect(JSON.parse(row.v)).toEqual(V);
  }, 120_000);

  test("a cart records one set for the cart; the lookup by any of its orders finds it", async () => {
    const r = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2, fields: {} }], paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}`, legal: { agreed: true, versions: V } });
    expect(r.ok).toBe(true);
    expect(consentsOf("cart", r.cartId).length).toBe(3);
    const look = await s.call("adminLegalConsents", { apiKey: OWNER_KEY, orderId: r.orders[1].id });
    expect(look.ok).toBe(true);
    expect(look.consents.map((c: any) => `${c.subjectType}:${c.docType}:v${c.version}`).sort()).toEqual(["cart:privacy:v1", "cart:refund:v1", "cart:terms:v1"]);
  }, 120_000);

  describe("a new version effective tomorrow", () => {
    test("publishing is owner only, checks the Markdown and the date", async () => {
      const helper = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "helper", scopes: ["settings:write"] });
      const base = { doc: "terms", bodyZh: "### 1. 新条款\n新的中文", bodyEn: "### 1. New terms\nNew English", changeNote: "测试", effectiveDate: tomorrow(), isMajor: false };
      expect((await s.call("adminPublishLegalDocument", { ...base, apiKey: helper.plainKey })).reason).toStartWith("owner_only");
      expect((await s.call("adminLegalOverview", { apiKey: helper.plainKey })).reason).toStartWith("owner_only");
      expect((await s.call("adminPublishLegalDocument", { ...base, apiKey: OWNER_KEY, bodyEn: "<img src=x onerror=alert(1)>" })).reason).toStartWith("markdown_not_allowed");
      expect((await s.call("adminPublishLegalDocument", { ...base, apiKey: OWNER_KEY, effectiveDate: beijingDate(Date.now() - DAY) })).reason).toStartWith("effective_date_past");
      expect((await s.call("adminPublishLegalDocument", { ...base, apiKey: OWNER_KEY, changeNote: " " })).reason).toStartWith("change_note_required");
    }, 120_000);

    test("today the old version shows, tomorrow the new one; old consents still point at v1", async () => {
      const pub = await s.call("adminPublishLegalDocument", { apiKey: OWNER_KEY, doc: "terms", bodyZh: "### 1. 新条款\n新的中文", bodyEn: "### 1. New terms\nNew English", changeNote: "第 2 版测试", effectiveDate: tomorrow(), isMajor: false });
      expect(pub).toMatchObject({ ok: true, version: 2 });
      expect(s.db.query("SELECT count(*) n FROM audit_log WHERE action = 'legal.published' AND target = 'legal:terms:v2'").get()).toEqual({ n: 1 });
      let page = await s.call("getLegalDocument", { doc: "terms" });
      expect(page.version).toBe(1);
      expect(page.history.map((h: any) => `${h.version}:${h.state}`)).toEqual(["2:pending", "1:current"]);
      expect((await s.call("getLegalVersions", {})).versions.terms).toBe(1);
      const overview = await s.call("adminLegalOverview", { apiKey: OWNER_KEY });
      const terms = overview.docs.find((d: any) => d.doc === "terms");
      expect(terms.current.version).toBe(1);
      expect(terms.pending.map((p: any) => p.version)).toEqual([2]);
      // an order placed today agrees to v1
      const today1 = await order({ legal: { agreed: true, versions: V } });
      expect(consentsOf("order", today1.order.id).find((c) => c.doc_type === "terms")!.version).toBe(1);

      // "tomorrow": move v2's start a day back (the table is append-only, so the test lifts the guard for this)
      s.db.exec("DROP TRIGGER legal_documents_no_update");
      s.db.query("UPDATE legal_documents SET effective_at = effective_at - ? WHERE doc_type = 'terms' AND version = 2").run(2 * DAY);
      s.db.exec("CREATE TRIGGER legal_documents_no_update BEFORE UPDATE ON legal_documents BEGIN SELECT RAISE(ABORT, 'legal_documents is append-only'); END");
      page = await s.call("getLegalDocument", { doc: "terms" });
      expect(page).toMatchObject({ version: 2, bodyEn: "### 1. New terms\nNew English" });
      expect((await s.call("getLegalDocument", { doc: "terms", version: 1 })).bodyZh).toContain("怀俄明");
      expect(consentsOf("order", firstOrder).find((c) => c.doc_type === "terms")!.version).toBe(1);
      expect(consentsOf("order", today1.order.id).find((c) => c.doc_type === "terms")!.version).toBe(1);
      // a page still showing v1 is sent back; with v2 the order records v2
      const stale = await order({ legal: { agreed: true, versions: V } });
      expect(stale.reason).toStartWith("legal_outdated");
      const fresh = await order({ legal: { agreed: true, versions: { ...V, terms: "2" } } });
      expect(fresh.ok).toBe(true);
      expect(consentsOf("order", fresh.order.id).find((c) => c.doc_type === "terms")!.version).toBe(2);
    }, 180_000);
  });
});

describe("partners accept the partner agreement", () => {
  test("first time: the partner must accept; until then changes are refused, looking is fine", async () => {
    const st = await s.call("partnerLegalStatus", { secretKey: AGENT_KEY });
    expect(st).toMatchObject({ ok: true, needs: true, why: "first", version: 1, viewOnly: true });
    const blocked = await s.call("agentSaveMyPrice", { secretKey: AGENT_KEY, specId: 1, customPriceYuan: 999 });
    expect(blocked.reason).toStartWith("legal_accept_required");
    expect((await s.call("agentPortalLogin", { secretKey: AGENT_KEY })).ok).toBe(true);
    expect((await s.call("partnerAcceptLegal", { secretKey: AGENT_KEY, version: 2 })).reason).toStartWith("legal_outdated");
    expect((await s.call("partnerAcceptLegal", { secretKey: AGENT_KEY, version: 1 })).ok).toBe(true);
    expect((await s.call("partnerLegalStatus", { secretKey: AGENT_KEY })).needs).toBe(false);
    const after = await s.call("agentSaveMyPrice", { secretKey: AGENT_KEY, specId: 1, customPriceYuan: 999 });
    expect(after.reason ?? "").not.toStartWith("legal_accept_required");
    const look = await s.call("adminLegalConsents", { apiKey: OWNER_KEY, partner: AGENT_EMAIL });
    expect(look.consents.map((c: any) => `${c.subjectId}:${c.docType}:v${c.version}`)).toEqual([`agent:${agentId}:agent:v1`]);
  }, 180_000);

  test("a wholesaler is asked too (orders through the API keep working)", async () => {
    const st = await s.call("partnerLegalStatus", { wholesalerKey: WH_KEY });
    expect(st).toMatchObject({ ok: true, needs: true, why: "first", viewOnly: false });
    expect((await s.call("partnerAcceptLegal", { wholesalerKey: WH_KEY, version: 1 })).ok).toBe(true);
    expect(consentsOf("partner", `wholesaler:${wholesalerId}`)).toEqual([{ doc_type: "agent", version: 1 }]);
  }, 120_000);

  test("a minor change asks nothing; a major change asks again on the next login", async () => {
    const minor = await s.call("adminPublishLegalDocument", { apiKey: OWNER_KEY, doc: "agent", bodyZh: "### 1. 合作\n小改", bodyEn: "### 1. Cooperation\nSmall edit", changeNote: "错别字", effectiveDate: today(), isMajor: false });
    expect(minor).toMatchObject({ ok: true, version: 2 });
    expect((await s.call("partnerLegalStatus", { secretKey: AGENT_KEY })).needs).toBe(false);
    const major = await s.call("adminPublishLegalDocument", { apiKey: OWNER_KEY, doc: "agent", bodyZh: "### 1. 合作\n大改", bodyEn: "### 1. Cooperation\nBig change", changeNote: "佣金规则调整", effectiveDate: today(), isMajor: true });
    expect(major).toMatchObject({ ok: true, version: 3 });
    const st = await s.call("partnerLegalStatus", { secretKey: AGENT_KEY });
    expect(st).toMatchObject({ needs: true, why: "major", version: 3, acceptedVersion: 1, changeNote: "佣金规则调整" });
    expect((await s.call("agentSaveMyPrice", { secretKey: AGENT_KEY, specId: 1, customPriceYuan: 999 })).reason).toStartWith("legal_accept_required");
    expect((await s.call("partnerAcceptLegal", { secretKey: AGENT_KEY, version: 3 })).ok).toBe(true);
    expect((await s.call("partnerLegalStatus", { secretKey: AGENT_KEY })).needs).toBe(false);
    // the setting off: only the prompt, nothing refused
    s.db.exec("UPDATE settings SET value = '0' WHERE key = 'legal_partner_accept_required'");
    expect((await s.call("partnerLegalStatus", { wholesalerKey: WH_KEY })).needs).toBe(true);
    s.db.exec("UPDATE settings SET value = '1' WHERE key = 'legal_partner_accept_required'");
  }, 180_000);

  test("the box on the partner application counts once the application is approved", async () => {
    const email = uniqueEmail();
    const app = await s.call("submitAgentApplication", { applicantName: "申请人", email, emailConfirm: email, contact: "@x", contactType: "twitter", channelText: "推特", agreementAccepted: true, thresholdAnswer: "accept" });
    expect(app.ok).toBe(true);
    expect(consentsOf("application", app.applicationId)).toEqual([{ doc_type: "agent", version: 3 }]);
    const ok = await s.call("adminApproveAgentApplication", { apiKey: OWNER_KEY, applicationId: app.applicationId, attributionDays: 30, mode: "random", reason: "测试" });
    expect(ok.ok).toBe(true);
    expect((await s.call("partnerLegalStatus", { secretKey: ok.plainKey })).needs).toBe(false);
  }, 180_000);
});

describe("back office", () => {
  test("company info: owner only, audited, public in the storefront", async () => {
    // the operator moved on start (core/main_operator.ts, 2026-11-20): only support_hours changes here
    const info = { company_legal_name: NEW_COMPANY, company_address: NEW_ADDRESS, support_email: "support@aiqq.io", privacy_email: "privacy@aiqq.io", support_hours: "北京时间 14:00-03:00", copyright_year: "2026" };
    const helper = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "helper2", scopes: ["settings:write"] });
    expect((await s.call("adminSaveCompanyInfo", { ...info, apiKey: helper.plainKey })).reason).toStartWith("owner_only");
    // the general settings call no longer changes the company card
    expect((await s.call("adminUpdateSetting", { apiKey: helper.plainKey, key: "company_legal_name", value: "X" })).ok).toBe(false);
    expect((await s.call("adminSaveCompanyInfo", { ...info, apiKey: OWNER_KEY })).ok).toBe(true);
    expect((await s.call("getStorefront", {})).settings.support_hours).toBe("北京时间 14:00-03:00");
    const a = s.db.query("SELECT before_json b, after_json a FROM audit_log WHERE action = 'legal.company_info_saved' ORDER BY id DESC").get() as any;
    expect(JSON.parse(a.a)).toEqual({ support_hours: "北京时间 14:00-03:00" });
  }, 120_000);

  test("publishing from the owner's browser session needs a fresh authenticator code", async () => {
    let cookie = "";
    const callC = async (action: string, args: Record<string, unknown> = {}) => {
      const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie: `sa_session=${cookie}` } : {}) }, body: JSON.stringify({ action, args }) });
      const m = /sa_session=([^;]*);/.exec(res.headers.get("set-cookie") || "");
      if (m) cookie = m[1]!;
      return ((await res.json()) as any).data;
    };
    expect((await s.call("authSetOwnerPassword", { apiKey: OWNER_KEY, password: OWNER_PW })).ok).toBe(true);
    const login = await callC("authLogin", { identity: "owner", login: "owner", password: OWNER_PW });
    const secret = new URL(login.setupTotp.otpauthUrl).searchParams.get("secret") || "";
    expect((await callC("authConfirmTotp", { code: totpCode(secret) })).ok).toBe(true);
    s.db.query("UPDATE sessions SET totp_verified_at = ? WHERE revoked = 0").run(Date.now() - 11 * 60_000);
    const args = { doc: "privacy", bodyZh: "### 1. 我们是谁\n改", bodyEn: "### 1. Who we are\nEdit", changeNote: "测试", effectiveDate: tomorrow(), isMajor: false };
    expect((await callC("adminPublishLegalDocument", args)).reason).toStartWith("step_up_required");
    expect((await callC("adminLegalOverview", {})).ok).toBe(true);
    s.db.query("UPDATE auth_credentials SET totp_last_step = 0").run();
    expect((await callC("authStepUp", { code: totpCode(secret) })).ok).toBe(true);
    expect(await callC("adminPublishLegalDocument", args)).toMatchObject({ ok: true, version: 2 });
  }, 180_000);
});

describe("maintenance", () => {
  test("legal pages and their text stay open while the shop is in maintenance", async () => {
    await Bun.write(join(s.dir, "MAINTENANCE"), "");
    await Bun.sleep(3200);
    const page = await fetch(`${s.url}/legal/refund`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("app");
    expect((await s.call("getLegalDocument", { doc: "refund" })).ok).toBe(true);
    expect((await s.raw("createOrder", { specId: 1 })).status).toBe(503);
  }, 60_000);
});
