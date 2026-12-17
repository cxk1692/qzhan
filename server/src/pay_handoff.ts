// Alipay on agent sites. The company Alipay account is
// signed for aiqq.io, so an agent domain does not open Alipay itself: the
// customer is sent to a payment-only page on the main site,
//   https://aiqq.io/pay/<order id>?t=<token>
// The token is "<expiry, base36 ms>.<agent host, base64url>.<signature>"; the
// signature is an HMAC over the order id, the host and the expiry, with a key
// derived from SA_ENCRYPTION_KEY (SA_PEPPER_SECRET when that is missing). It
// opens only that order, only until it expires (30 minutes), and carries no
// email or lookup password. The host is where Alipay sends the customer back.
import { createHmac, timingSafeEqual } from "node:crypto";

export const PAY_HANDOFF_TTL_MS = 30 * 60 * 1000;

/** The signing key, or null when the server has neither secret (then there is no handoff). */
export function payHandoffKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  const raw = (env.SA_ENCRYPTION_KEY ?? "").trim();
  const enc = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  const base = enc.length === 32 ? enc : env.SA_PEPPER_SECRET ? Buffer.from(env.SA_PEPPER_SECRET, "utf8") : null;
  return base ? createHmac("sha256", base).update("alipay-handoff-v1").digest() : null;
}

const sigOf = (key: Buffer, orderId: string, host: string, exp: number) =>
  createHmac("sha256", key).update(`${orderId}\n${host}\n${exp}`).digest("base64url").slice(0, 32);

export function signPayHandoff(key: Buffer, orderId: string, host: string, exp: number): string {
  return `${exp.toString(36)}.${Buffer.from(host, "utf8").toString("base64url")}.${sigOf(key, orderId, host, exp)}`;
}

export type HandoffCheck = { ok: true; host: string; exp: number } | { ok: false; reason: "handoff_invalid" | "handoff_expired"; host: string };

/** The agent host a token was made for, if it is genuine for this order and not expired. */
export function verifyPayHandoff(key: Buffer | null, orderId: string, token: string, at = Date.now()): HandoffCheck {
  const bad: HandoffCheck = { ok: false, reason: "handoff_invalid", host: "" };
  if (!key || !orderId || typeof token !== "string" || token.length > 400) return bad;
  const parts = token.split(".");
  if (parts.length !== 3 || !/^[0-9a-z]{1,12}$/.test(parts[0]!) || !/^[A-Za-z0-9_-]{1,340}$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{32}$/.test(parts[2]!)) return bad;
  const exp = parseInt(parts[0]!, 36);
  const host = Buffer.from(parts[1]!, "base64url").toString("utf8");
  if (!Number.isFinite(exp) || !/^[a-z0-9.-]{1,253}$/.test(host)) return bad;
  const want = Buffer.from(sigOf(key, orderId, host, exp));
  const got = Buffer.from(parts[2]!);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return bad;
  if (exp <= at) return { ok: false, reason: "handoff_expired", host };
  return { ok: true, host, exp };
}
