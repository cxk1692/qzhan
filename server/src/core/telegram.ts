// 地基 A · Telegram commands (熔断清单 A 第 11 条的底座).
//
// Only the jobs process reads Telegram (getUpdates); the web server never does,
// so there is one reader and no webhook to protect. Only messages from
// TELEGRAM_CHAT_ID count; everything else is dropped without an answer.
// Commands are registered by the lines that own them (L3 registers 「熔断」);
// the foundation registers 「状态」.
import type { Ctx } from "../space-sdk";
import { auditRow, sq } from "./db";
import { sendTelegram } from "./alerts";
import { gateStatus } from "./site_gate";

export type TelegramUpdate = { update_id: number; message?: { chat?: { id?: number | string }; text?: string }; callback_query?: { id: string; data?: string; message?: { chat?: { id?: number | string } } } };
export type TelegramCommand = {
  /** first word of the message, e.g. "状态" or "熔断" */
  word: string;
  /** what to answer (sent back to the chat); never throws */
  run(ctx: Ctx, args: string[]): Promise<string> | string;
};
const commands = new Map<string, TelegramCommand>();
/** callback_query handlers (buttons), by data prefix */
const buttons = new Map<string, (ctx: Ctx, data: string) => Promise<string> | string>();

export function registerTelegramCommand(cmd: TelegramCommand): void {
  commands.set(cmd.word, cmd);
}
export function registerTelegramButton(prefix: string, fn: (ctx: Ctx, data: string) => Promise<string> | string): void {
  buttons.set(prefix, fn);
}

// built-in: 「状态」 answers the site gate state (L3 registers 「熔断」 next to it)
registerTelegramCommand({
  word: "状态",
  run() {
    const g = gateStatus();
    const lv = ["0（正常）", "1（停接单）", "2（停出货）", "3（全站锁定）"][g.breaker.level];
    return `网站状态\n维护：${g.maintenance ? "开" : "关"}\n熔断档位：${lv}${g.breaker.reason ? `\n原因：${g.breaker.reason}` : ""}`;
  },
});

let jobsProcess = false;
/** The jobs runner calls this once at start: only that process may poll. */
export function markJobsProcess(): void {
  jobsProcess = true;
}

/** Handle a batch of updates (exported for tests: no network). */
export async function handleTelegramUpdates(ctx: Ctx, updates: TelegramUpdate[], allowedChat: string, reply: (text: string) => Promise<unknown> = sendTelegram): Promise<{ handled: number; ignored: number }> {
  let handled = 0, ignored = 0;
  for (const u of updates) {
    const chat = String(u.message?.chat?.id ?? u.callback_query?.message?.chat?.id ?? "");
    if (!allowedChat || chat !== allowedChat) { ignored++; continue; }
    if (u.callback_query) {
      const data = u.callback_query.data ?? "";
      const fn = [...buttons.entries()].find(([p]) => data.startsWith(p))?.[1];
      if (!fn) { ignored++; continue; }
      const answer = await Promise.resolve(fn(ctx, data)).catch((e) => `出错：${e instanceof Error ? e.message : String(e)}`);
      auditRow(ctx, "telegram", "telegram.button", data.split(":")[0] ?? "", {}, { operatorType: "owner", operatorId: "telegram" });
      await reply(answer);
      handled++;
      continue;
    }
    const words = (u.message?.text ?? "").trim().split(/\s+/).filter(Boolean);
    const cmd = words[0] ? commands.get(words[0]) : undefined;
    if (!cmd) { ignored++; continue; }
    const answer = await Promise.resolve(cmd.run(ctx, words.slice(1))).catch((e) => `出错：${e instanceof Error ? e.message : String(e)}`);
    // never log the arguments (a passphrase may be among them)
    auditRow(ctx, "telegram", "telegram.command", cmd.word, {}, { operatorType: "owner", operatorId: "telegram" });
    await reply(answer);
    handled++;
  }
  return { handled, ignored };
}

/** Jobs process: read new updates once (offset kept in job_state "telegram_offset"). */
export async function pollTelegram(ctx: Ctx): Promise<{ handled: number; ignored: number; skipped?: string }> {
  if (!jobsProcess) return { handled: 0, ignored: 0, skipped: "not_jobs_process" };
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chat = (process.env.TELEGRAM_CHAT_ID ?? "").trim();
  if (!token || !chat) return { handled: 0, ignored: 0, skipped: "not_configured" };
  const db = sq(ctx);
  const offRow = db.query("SELECT value FROM job_state WHERE key = 'telegram_offset'").get() as { value: string } | null;
  const offset = Number(offRow?.value ?? "0") || 0;
  const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates?timeout=0&offset=${offset}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`telegram getUpdates http ${res.status}`);
  const body = (await res.json()) as { ok: boolean; result?: TelegramUpdate[] };
  const updates = body.result ?? [];
  if (updates.length === 0) return { handled: 0, ignored: 0 };
  const next = Math.max(...updates.map((u) => u.update_id)) + 1;
  // move the offset first: a command must never run twice
  db.query("INSERT INTO job_state (key, value) VALUES ('telegram_offset', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(next));
  return handleTelegramUpdates(ctx, updates, chat);
}
