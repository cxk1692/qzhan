// Pure scheduling/time helpers (no database), unit-tested in schedule.test.ts.

export type Schedule =
  | { kind: "interval"; seconds: number }
  // Weekly at a wall-clock time in a time zone, e.g. Tuesday 09:00 London.
  | { kind: "weekly"; dow: number; hour: number; minute: number; tz: string };

// ---- time helpers (DST-safe for a named zone) ----

/** Offset in ms of `tz` from UTC at instant `at`. */
function tzOffsetMs(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - at.getTime();
}

/** Wall-clock fields of `at` in `tz`. */
export function zonedParts(at: Date, tz: string) {
  const local = new Date(at.getTime() + tzOffsetMs(at, tz));
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth(),
    day: local.getUTCDate(),
    dow: local.getUTCDay(),
    hour: local.getUTCHours(),
    minute: local.getUTCMinutes(),
  };
}

/** UTC instant of local midnight for the given local date in `tz`. */
export function zonedMidnight(year: number, month: number, day: number, tz: string): number {
  const guess = Date.UTC(year, month, day);
  // Two passes handle a DST change between the guess and the real instant.
  let t = guess - tzOffsetMs(new Date(guess), tz);
  t = guess - tzOffsetMs(new Date(t), tz);
  return t;
}

/** Previous Tuesday 00:00 → this Tuesday 00:00 (local), end exclusive − 1 ms. */
export function lastSettlementWeek(at: Date, tz: string): { start: number; end: number } {
  const p = zonedParts(at, tz);
  const daysSinceTue = (p.dow - 2 + 7) % 7;
  const thisTue = new Date(Date.UTC(p.year, p.month, p.day - daysSinceTue));
  const lastTue = new Date(Date.UTC(p.year, p.month, p.day - daysSinceTue - 7));
  const end = zonedMidnight(thisTue.getUTCFullYear(), thisTue.getUTCMonth(), thisTue.getUTCDate(), tz) - 1;
  const start = zonedMidnight(lastTue.getUTCFullYear(), lastTue.getUTCMonth(), lastTue.getUTCDate(), tz);
  return { start, end };
}

/** Whether a weekly schedule is due: the slot time has passed and it has not run since. */
export function weeklyDue(s: Extract<Schedule, { kind: "weekly" }>, at: Date, lastStartedAt: number | null): boolean {
  const p = zonedParts(at, s.tz);
  const daysSince = (p.dow - s.dow + 7) % 7;
  const slotDay = new Date(Date.UTC(p.year, p.month, p.day - daysSince));
  const slot =
    zonedMidnight(slotDay.getUTCFullYear(), slotDay.getUTCMonth(), slotDay.getUTCDate(), s.tz) +
    (s.hour * 60 + s.minute) * 60_000;
  if (at.getTime() < slot) return false; // this week's slot not reached yet
  return (lastStartedAt ?? 0) < slot;
}
