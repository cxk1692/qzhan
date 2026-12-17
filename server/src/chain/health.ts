// A chain the USDT scan can't read. 2026-11-07: Polygon and BSC went up to 17 hours with only a line in the jobs log, and with
// the engine on an owner can't confirm USDT by hand, so a paying customer would just wait. Now: 30 minutes without one good tick
import type { Ctx } from "../space-sdk";
import { emit as emitAlert } from "../core/alerts";
import { now, sq } from "../core/db";
import { isHostedShop, isSelfHosted } from "../core/hosted";
import { stateGet, stateSet } from "../core/job_state";
import { CHAIN_KEYS, USDT_CHAINS, type ChainKey } from "./constants";

export const CHAIN_DOWN_MS = 30 * 60_000;
export type ChainNotice = { chain: ChainKey; label: string; state: "down" | "up"; since: number; error: string };
type Mark = { since: number; error: string; told: boolean };

export const chainDownKey = (c: ChainKey) => `usdt_chain_down_${c}`;
function readMark(ctx: Ctx, c: ChainKey): Mark | null {
  try { return (JSON.parse(stateGet(ctx, chainDownKey(c), "null")) as Mark | null) ?? null; } catch { return null; }
}
const writeMark = (ctx: Ctx, c: ChainKey, m: Mark) => stateSet(ctx, chainDownKey(c), JSON.stringify(m));
const clearMark = (ctx: Ctx, c: ChainKey) => { sq(ctx).query("DELETE FROM job_state WHERE key = ?").run(chainDownKey(c)); };

async function tellOperator(ctx: Ctx, n: ChainNotice): Promise<boolean> {
  // a shop we host tells the 总控台; 单店版 and aiqq.io mail their own owner
  if (isHostedShop() && !isSelfHosted()) {
    const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
    const shop = (process.env.SA_SHOP_ID ?? "").trim();
    const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
    if (!base || !shop || !token) return false;
    try {
      const res = await fetch(`${base}/chain-alert/${encodeURIComponent(shop)}`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(n), signal: AbortSignal.timeout(15_000),
      });
      return res.ok && ((await res.json()) as { ok?: boolean }).ok === true;
    } catch { return false; }
  }
  const down = n.state === "down";
  await emitAlert(ctx, "usdt_chain_down", {
    subject: down ? `【AI基地】USDT 读不了 ${n.label}，已超过 30 分钟` : `【AI基地】USDT 又能读 ${n.label} 了`,
    body: down
      ? `${isSelfHosted() ? "本店" : "官网"}连续 30 分钟读不到 ${n.label} 上的到账。\n错误：${n.error}\n\n这段时间转到这条链的 USDT 不会自动确认。恢复后会从中断的地方补扫（断了超过一天或从没扫成功过的部分要人工核对）。`
      : `${n.label} 恢复了，USDT 会继续自动确认，中断期间的到账会补扫。`,
  });
  return true;
}

/**
 * After each scan. A chain missing from the report (the engine was turned off, or no chain report at all) counts as fine.
 * A chain that fails once or twice and recovers tells nobody.
 */
export async function chainHealth(ctx: Ctx, rep: { chain: ChainKey; ok: boolean; error?: string }[], tell: (ctx: Ctx, n: ChainNotice) => Promise<boolean> = tellOperator): Promise<void> {
  for (const chain of CHAIN_KEYS) {
    const r = rep.find((x) => x.chain === chain);
    const mark = readMark(ctx, chain);
    const label = USDT_CHAINS[chain].label;
    if (!r || r.ok) {
      if (!mark) continue;
      if (!mark.told || (await tell(ctx, { chain, label, state: "up", since: mark.since, error: "" }))) clearMark(ctx, chain);
      continue;
    }
    const error = String(r.error ?? "").slice(0, 200);
    if (!mark) { writeMark(ctx, chain, { since: now(), error, told: false }); continue; }
    if (mark.told || now() - mark.since < CHAIN_DOWN_MS) continue;
    if (await tell(ctx, { chain, label, state: "down", since: mark.since, error })) writeMark(ctx, chain, { ...mark, error, told: true });
  }
}
