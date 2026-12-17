// 地基 B (2026-10-25): sub-order status columns change only through transition()
// (src/core/order_state.ts) and every delivery path asks deliveryGate first.
// These are source scans: they fail when new code writes a status column
// directly, or when a delivery path stops calling the gate.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "../src");
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") && !p.endsWith(".test.ts") ? [p] : [];
  });
}
const rel = (p: string) => p.slice(SRC.length + 1).replace(/\\/g, "/");

// direct writes: update(schema.<sub-order table>).set({ … status / paymentStatus / fulfillmentStatus: … })
const DRIZZLE_WRITE = /update\(schema\.(orders|cardApplications|cardRecharges|gptSubscriptions|wholesalerOrders)\)\s*\.set\(\{([\s\S]*?)\}\)/g;
const STATUS_KEY = /(^|[\s,{])(status|paymentStatus|fulfillmentStatus)\s*:/;
const RAW_WRITE = /UPDATE\s+(orders|card_applications|card_recharges|gpt_subscriptions|wholesaler_orders)\s+SET\s+(?:(?!WHERE)[^;`"])*?\b(status|payment_status|fulfillment_status)\s*=/gi;

function directWrites(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of files(SRC)) {
    const r = rel(f);
    if (r === "core/order_state.ts") continue;
    const text = readFileSync(f, "utf8");
    let n = 0;
    for (const m of text.matchAll(DRIZZLE_WRITE)) if (STATUS_KEY.test(m[2]!)) n++;
    for (const _ of text.matchAll(RAW_WRITE)) n++;
    if (n) out[r] = n;
  }
  return out;
}

/**
 * Legacy direct writes that are still to be moved onto transition() (later
 * cleanup, see docs/refactor/phase5-foundation.md). These numbers may only go
 * DOWN: lower them when you convert a write; never raise them.
 */
const LEGACY_BASELINE: Record<string, number> = {
  "actions.ts": 63,
};

test("no new direct writes to sub-order status columns (use transition())", () => {
  const now = directWrites();
  const grown = Object.entries(now).filter(([f, n]) => n > (LEGACY_BASELINE[f] ?? 0)).map(([f, n]) => `${f}: ${n} (allowed ${LEGACY_BASELINE[f] ?? 0})`);
  if (grown.length) console.log("direct status writes now:", JSON.stringify(now));
  expect(grown).toEqual([]);
});

test("the core modules write statuses only through transition()", () => {
  const now = directWrites();
  expect(Object.keys(now).filter((f) => f.startsWith("core/"))).toEqual([]);
});

// every delivery path asks the one gate (统一规范 第 4 条)
const DELIVERY_PATHS: [file: string, fn: RegExp][] = [
  ["actions.ts", /async function deliverPaid\([\s\S]*?\n}\n/],
  ["actions.ts", /export async function retryOutOfStockOrders\([\s\S]*?\n}\n/],
  ["actions.ts", /async function runCompensationScan\([\s\S]*?\n}\n/],
  ["actions.ts", /async function runWatchdogScan\([\s\S]*?\n}\n/],
  ["actions.ts", /export async function processGptSubscriptionAuto\([\s\S]*?\n}\n/],
  ["actions.ts", /confirmCardApplicationPaid: defineAction\([\s\S]*?\n  }\),\n/],
  ["actions.ts", /confirmCardRechargePaid: defineAction\([\s\S]*?\n  }\),\n/],
  ["actions.ts", /wholesalerCreateOrder: defineAction\([\s\S]*?\n  }\),\n/],
];
test("every delivery path calls deliveryGate", () => {
  const missing: string[] = [];
  for (const [file, re] of DELIVERY_PATHS) {
    const m = readFileSync(join(SRC, file), "utf8").match(re);
    if (!m) { missing.push(`${file} ${re.source.slice(0, 40)} (not found)`); continue; }
    if (!m[0].includes("deliveryGate(")) missing.push(`${file} ${re.source.slice(0, 40)}`);
  }
  expect(missing).toEqual([]);
});

test("payments are confirmed only through confirmPayment (no direct 已提交 → 已支付 claims)", () => {
  const offenders: string[] = [];
  for (const f of files(SRC)) {
    const r = rel(f);
    if (r.startsWith("core/")) continue;
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(DRIZZLE_WRITE)) if (/status:\s*"已支付"/.test(m[2]!) && /paymentStatus:\s*"已确认"/.test(m[2]!)) offenders.push(`${r}: ${text.slice(m.index ?? 0, (m.index ?? 0) + m[0].length + 60)}`);
  }
  // the drill (adminRunDrills) fakes a paid order on purpose to test the compensation scan
  const left = offenders.filter((o) => !o.includes("o3.id"));
  if (left.length) console.log(left);
  expect(left).toEqual([]);
});
