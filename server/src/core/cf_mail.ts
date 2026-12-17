// Cloudflare 发信.
// ok:true goes through Resend as before. The switch is the 总控台's
// (设置 › 发信 › Cloudflare 发信: 关 / 只开官网和总控台 / 全开):
//  - aiqq.io (官网): straight to the relay with the project key `qzhan` (it may only send from noreply@aiqq.io). The 总控台 made that
//    key and hands it over signed (qzhanControlAdmin op cf_mail); kept sealed here, never shown.
//  - a hosted shop never holds a Cloudflare key: its platform mail goes to the 总控台 (/shop-mail/<shop>, with the shop's own token),
//    which sends it from <shop>@<sending domain> with the key `qzhanshop`, only while the signed state says cfMail (全开). The 总控台
//    keeps the pause and the daily allowance there too. An owner's own mail account (their own Resend key) is never touched.
import type { Ctx } from "../space-sdk";
import { openSecret, sealSecret } from "../plugins/secrets";
import { isHostedShop } from "./hosted";
import { stateGet, stateSet } from "./job_state";
import { currentPlan } from "./plan";

/** what the relay (or the 总控台 for a shop) needs; the same body as Resend's */
export type CfMail = { from: string; to: string; subject: string; text: string; html?: string };
/** tried: a Cloudflare way was open for this mail. fallback: Resend may still send it (false: the 总控台 said no on purpose: paused, its allowance) */
export type CfResult = { ok: true; id: string } | { ok: false; tried: boolean; fallback: boolean; error: string };

const RELAY_TIMEOUT = 8_000;
/** the 总控台 waits up to 8 s on the relay itself */
const CONTROL_TIMEOUT = 10_000;
/** the 总控台's answers that are a «no», not a failure: Resend must not send these either */
const NO_FALLBACK = new Set(["paused", "daily_cap", "closed"]);

const fromAddressOf = (from: string) => (/<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
const fromNameOf = (from: string) => (/^\s*"?([^"<]*?)"?\s*<[^<>]+>\s*$/.exec(from)?.[1] ?? "").trim();

/** aiqq.io: the 总控台's switch and key, as last handed over */
export function siteCfMail(ctx: Ctx): { on: boolean; url: string; key: string } {
  const on = stateGet(ctx, "cf_mail_on") === "1";
  const url = stateGet(ctx, "cf_mail_url").trim().replace(/\/+$/, "");
  const key = on ? openSecret(stateGet(ctx, "cf_mail_key")) : "";
  return { on: on && /^https:\/\//.test(url) && !!key, url, key };
}
/** the 总控台 hands over (qzhanControlAdmin op cf_mail): on / off, the relay's address and the `qzhan` key. Says what changed. */
export function saveSiteCfMail(ctx: Ctx, on: boolean, url: string, key: string): string {
  const clean = url.trim().replace(/\/+$/, "");
  if (on && (!/^https:\/\/[^\s/]+$/.test(clean) || !/^qzhan\.[A-Za-z0-9_-]{32,}$/.test(key))) return "bad";
  stateSet(ctx, "cf_mail_on", on ? "1" : "");
  stateSet(ctx, "cf_mail_url", on ? clean : "");
  stateSet(ctx, "cf_mail_key", on ? sealSecret(key) : "");
  return on ? "on" : "off";
}

/** which Cloudflare way this mail may take, or null (then only Resend, as before) */
function route(ctx: Ctx, from: string, platformMail: boolean): { kind: "relay"; url: string; key: string } | { kind: "control"; base: string; token: string; shop: string } | null {
  if (isHostedShop()) {
    if (!platformMail || currentPlan(ctx).state?.cfMail !== true) return null;
    const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
    const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
    const shop = (process.env.SA_SHOP_ID ?? "").trim();
    return base && token && /^[a-z][a-z0-9-]{1,29}$/.test(shop) ? { kind: "control", base, token, shop } : null;
  }
  const s = siteCfMail(ctx);
  // the key may only send from noreply@aiqq.io (the relay and Cloudflare both check); anything else goes to Resend at once
  return s.on && fromAddressOf(from).endsWith("@aiqq.io") ? { kind: "relay", url: s.url, key: s.key } : null;
}

/** Cloudflare can take this mail (so a missing Resend key is no reason to skip it) */
export function cfMailOpen(ctx: Ctx, from: string, platformMail: boolean): boolean {
  return route(ctx, from, platformMail) !== null;
}

/** one mail through Cloudflare; never throws */
export async function sendViaCloudflare(ctx: Ctx, m: CfMail, platformMail: boolean): Promise<CfResult> {
  const r = route(ctx, m.from, platformMail);
  if (!r) return { ok: false, tried: false, fallback: true, error: "" };
  try {
    if (r.kind === "relay") {
      const res = await fetch(`${r.url}/send`, {
        method: "POST",
        headers: { authorization: `Bearer ${r.key}`, "content-type": "application/json" },
        body: JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) }),
        signal: AbortSignal.timeout(RELAY_TIMEOUT),
      });
      const d = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; error?: string };
      if (res.ok && d.ok === true) return { ok: true, id: String(d.id ?? "") };
      return { ok: false, tried: true, fallback: true, error: `cloudflare ${res.status}: ${String(d.error ?? "").slice(0, 120)}` };
    }
    const res = await fetch(`${r.base}/shop-mail/${encodeURIComponent(r.shop)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${r.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: fromNameOf(m.from), to: m.to, subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) }),
      signal: AbortSignal.timeout(CONTROL_TIMEOUT),
    });
    const d = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; reason?: string };
    if (res.ok && d.ok === true) return { ok: true, id: String(d.id ?? "") };
    const reason = String(d.reason ?? `http ${res.status}`).slice(0, 160);
    return { ok: false, tried: true, fallback: !NO_FALLBACK.has(reason.split(":")[0]!.trim()), error: `cloudflare: ${reason}` };
  } catch (e) {
    return { ok: false, tried: true, fallback: true, error: `cloudflare: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
  }
}
