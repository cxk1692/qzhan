// 卡充值不用完整卡号 (2026-10-22): customers only ever see the last 4 (查看我的卡),
// so a recharge can find the card by holder name + ID number + last 4, the same
// way viewCard does (hash match, 10 misses per holder an hour). The full-number
// path keeps working for old users.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const KEY = Buffer.alloc(32, 9).toString("base64");
const ID = "G12345678";
const NUMBER = "4222333344445555";
const OLD_PLAIN = "4000000000007777";
let s: TestServer;
let plat = "";

beforeAll(async () => {
  s = await startServer({ SA_ENCRYPTION_KEY: KEY });
  plat = (s.db.query("SELECT value FROM settings WHERE key = 'current_card_platform'").get() as any)?.value ?? "platform-a";
  s.db.query("UPDATE card_platforms SET recharge_min_cny = 0, issue_channel = 'api', fund_channel = 'api', instance_key = '' WHERE key = ?").run(plat);
  const t = Date.now();
  const hash = await Bun.password.hash(ID);
  s.db.query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, first_topup_usd, status, payment_status, fulfillment_status, platform_key, created_at, updated_at) VALUES ('RH-1', 'LI SI', 'li@example.com', ?, '10', '已支付', '已确认', '待人工', ?, ?, ?)").run(hash, plat, t, t);
  // a card from before card numbers were hashed (plain number in card_number)
  s.db.query("INSERT INTO card_registry (card_number, last4, holder_name, lookup_secret_hash, platform_key, balance_usd, created_at) VALUES (?, '7777', 'WANG WU', ?, ?, '1.00', ?)").run(OLD_PLAIN, hash, plat, t);
}, 120_000);
afterAll(async () => { await s?.stop(); });

const pay = { email: "r@example.com", amountCny: 100, paymentMethod: "alipay", paymentName: "支付宝" };
const byHolder = (holderName: string, idNumber: string, last4: string) => s.call("rechargeCard", { ...pay, holderName, idNumber, last4, paymentProof: `P-${Math.random()}` });
const cardRefOf = (id: string) => (s.db.query("SELECT card_number n, card_last4 l FROM card_recharges WHERE id = ?").get(id) as any);

test("a card is recharged with holder name + ID number + last 4, and the recharge finds it when paid", async () => {
  expect((await s.call("adminManualIssueCard", { apiKey: OWNER_KEY, applicationId: "RH-1", cardNumber: NUMBER, expiry: "12/29", cvv: "123", secondConfirm: true })).ok).toBe(true);
  const r = await byHolder(" LI SI ", ID, "5555");
  expect(r.ok).toBe(true);
  const ref = cardRefOf(r.rechargeId);
  expect(ref.l).toBe("5555");
  expect(ref.n).toStartWith("cn1:");
  // the same reference the full-number path writes
  const full = await s.call("rechargeCard", { ...pay, cardNumber: NUMBER, paymentProof: `P-${Math.random()}` });
  expect(full.ok).toBe(true);
  expect(cardRefOf(full.rechargeId).n).toBe(ref.n);
  expect((await s.call("confirmCardRechargePaid", { rechargeId: r.rechargeId, source: "admin", apiKey: OWNER_KEY })).reason).toBe("manual_queued");
});

test("an old card stored in plain text is found too, and its recharge keeps only the hash", async () => {
  const r = await byHolder("WANG WU", ID, "7777");
  expect(r.ok).toBe(true);
  expect(cardRefOf(r.rechargeId).n).toStartWith("cn1:");
  // exactly what typing the full number writes (the start-up conversion hashes the card itself)
  const full = await s.call("rechargeCard", { ...pay, cardNumber: OLD_PLAIN, paymentProof: `P-${Math.random()}` });
  expect(cardRefOf(full.rechargeId).n).toBe(cardRefOf(r.rechargeId).n);
});

test("wrong details find nothing; missing details are refused; 10 misses lock the holder for an hour", async () => {
  expect((await byHolder("LI SI", "WRONG-ID", "5555")).reason).toStartWith("not_found");
  expect((await byHolder("LI SI", ID, "0000")).reason).toStartWith("not_found");
  expect((await s.call("rechargeCard", { ...pay, holderName: "LI SI", paymentProof: `P-${Math.random()}` })).reason).toStartWith("card_details_required");
  // the misses add up with 查看我的卡's
  for (let i = 0; i < 4; i++) await s.call("viewCard", { holderName: "LI SI", idNumber: `BAD-${i}`, last4: "5555" });
  for (let i = 0; i < 4; i++) await byHolder("LI SI", `BAD-${i}`, "5555");
  const locked = await byHolder("LI SI", ID, "5555");
  expect(locked.ok).toBe(false);
  expect(locked.reason).toStartWith("too_many_attempts");
  expect((await s.call("viewCard", { holderName: "LI SI", idNumber: ID, last4: "5555" })).reason).toStartWith("too_many_attempts");
  expect((s.db.query("SELECT COUNT(*) n FROM card_recharges WHERE card_last4 = '5555'").get() as any).n).toBe(2);
});
