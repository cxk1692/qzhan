// Coupon rules that need no database (2026-10-27): how a typed code is read,
// and how the admin's coupon dates (Beijing dates) become timestamps.

/** Coupon dates are Beijing dates (UTC+8, no summer time). */
export const COUPON_TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * The code as the customer meant it: full-width letters and digits become normal
 * ones (Chinese input methods), spaces anywhere are dropped. Compared without case.
 */
export function normCouponCode(raw: string): string {
  return (raw ?? "").normalize("NFKC").replace(/\s+/g, "");
}

/** Several codes typed in one box ("A,B", "A；B"): a payment takes one coupon only. */
export function looksLikeSeveralCodes(raw: string): boolean {
  return /[,，;；、|/]/.test((raw ?? "").normalize("NFKC").trim().replace(/^[,，;；、|/\s]+|[,，;；、|/\s]+$/g, ""));
}

/** "YYYY-MM-DD" (Beijing) to the timestamp of that day's start, or end when `end`. */
export function beijingDayMs(date: string, end: boolean): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const start = Date.UTC(y, mo - 1, d) - COUPON_TZ_OFFSET_MS;
  const check = new Date(start + COUPON_TZ_OFFSET_MS);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null; // 2026-02-30
  return end ? start + 24 * 60 * 60 * 1000 - 1 : start;
}

/** "YYYY-MM-DDTHH:mm" (Beijing wall clock) to a timestamp. */
export function beijingDateTimeMs(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const day = beijingDayMs(`${m[1]}-${m[2]}-${m[3]}`, false);
  const h = Number(m[4]), mi = Number(m[5]), s = Number(m[6] ?? 0);
  if (day == null || h > 23 || mi > 59 || s > 59) return null;
  return day + ((h * 60 + mi) * 60 + s) * 1000;
}

/**
 * A coupon date from the admin: a timestamp (kept), a Beijing date (start of the
 * day for "from", end of the day for "to", so the last day still works), or a
 * Beijing date and time. Empty means no limit. `undefined` result = cannot read it.
 */
export function parseCouponDate(value: number | string | null | undefined, kind: "from" | "to"): number | null | undefined {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : undefined;
  const v = value.trim();
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return beijingDayMs(v, kind === "to") ?? undefined;
  return beijingDateTimeMs(v) ?? undefined;
}

/** A timestamp as a Beijing date, "YYYY-MM-DD". */
export function beijingDate(ms: number): string {
  return new Date(ms + COUPON_TZ_OFFSET_MS).toISOString().slice(0, 10);
}

/** A timestamp as Beijing date and time, "YYYY-MM-DD HH:mm". */
export function beijingDateTime(ms: number): string {
  return new Date(ms + COUPON_TZ_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");
}
