// Alerts to the owner from the jobs process.
//
// 地基 A (2026-10-25): this is now a thin wrapper over alerts.emit
// (core/alerts.ts), the same function the web server uses: one registry, one
// throttle table, one Telegram sender, one owner mailer (the Resend key comes
// from the live email instance, else RESEND_API_KEY). `dedupeKey` +
// `minIntervalMs` still stop the same alert from repeating every run (default:
// at most once a day per key). Every alert sent is also kept in job_state
// "alerts" for the admin jobs page, as before.
import { emit } from "../core/alerts";
import { ctx, loadState, now, saveState } from "./runtime";

type AlertLog = { items: { at: number; key: string; text: string }[]; lastSent: Record<string, number> };

const DAY = 24 * 60 * 60 * 1000;

export async function notify(dedupeKey: string, text: string, minIntervalMs = DAY): Promise<boolean> {
  const body = `【AI基地】${text}`;
  const r = await emit(ctx, dedupeKey, {
    subject: `【AI基地】${text.split("\n")[0]!.slice(0, 60)}`,
    body,
    everyMin: Math.max(0, Math.round(minIntervalMs / 60_000)),
    destinations: ["telegram", "email"],
    urgent: false,
  });
  if (r.throttled) return false;
  const log = loadState<AlertLog>("alerts", { items: [], lastSent: {} });
  log.lastSent[dedupeKey] = now();
  // keep the map small: unique keys (with a timestamp) are only useful for the list
  for (const [k, at] of Object.entries(log.lastSent)) if (now() - at > 7 * DAY) delete log.lastSent[k];
  log.items = [{ at: now(), key: dedupeKey, text }, ...log.items].slice(0, 100);
  saveState("alerts", log);
  return true;
}
