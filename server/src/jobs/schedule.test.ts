import { expect, test } from "bun:test";
import { lastSettlementWeek, weeklyDue, zonedMidnight } from "./schedule";

const LONDON = "Europe/London";
const weeklyTue9 = { kind: "weekly" as const, dow: 2, hour: 9, minute: 0, tz: LONDON };

test("London midnight respects summer time (BST = UTC+1)", () => {
  // 2026-10-20 00:00 BST = 2026-10-19 23:00 UTC
  expect(new Date(zonedMidnight(2026, 9, 20, LONDON)).toISOString()).toBe("2026-10-19T23:00:00.000Z");
});

test("London midnight respects winter time (GMT = UTC+0)", () => {
  expect(new Date(zonedMidnight(2026, 11, 1, LONDON)).toISOString()).toBe("2026-12-01T00:00:00.000Z");
});

test("settlement week is previous Tuesday 00:00 to this Tuesday 00:00", () => {
  // Tuesday 2026-10-20 09:05 BST
  const { start, end } = lastSettlementWeek(new Date("2026-10-20T08:05:00Z"), LONDON);
  expect(new Date(start).toISOString()).toBe("2026-10-12T23:00:00.000Z"); // Tue 13 Oct 00:00 BST
  expect(new Date(end + 1).toISOString()).toBe("2026-10-19T23:00:00.000Z"); // Tue 20 Oct 00:00 BST
});

test("settlement week spanning the October clock change", () => {
  // Tuesday 2026-10-27 09:00 GMT (clocks went back on Sun 25 Oct)
  const { start, end } = lastSettlementWeek(new Date("2026-10-27T09:00:00Z"), LONDON);
  expect(new Date(start).toISOString()).toBe("2026-10-19T23:00:00.000Z"); // Tue 20 Oct 00:00 BST
  expect(new Date(end + 1).toISOString()).toBe("2026-10-27T00:00:00.000Z"); // Tue 27 Oct 00:00 GMT
});

test("weekly job is due once after its slot, not before", () => {
  const slot = new Date("2026-10-20T08:00:00Z"); // Tue 09:00 BST
  expect(weeklyDue(weeklyTue9, new Date("2026-10-20T07:59:00Z"), null)).toBe(false);
  expect(weeklyDue(weeklyTue9, new Date("2026-10-20T08:01:00Z"), null)).toBe(true);
  // already ran after the slot → not due again this week
  expect(weeklyDue(weeklyTue9, new Date("2026-10-21T10:00:00Z"), slot.getTime() + 60_000)).toBe(false);
  // next week's slot
  expect(weeklyDue(weeklyTue9, new Date("2026-10-27T09:30:00Z"), slot.getTime() + 60_000)).toBe(true);
});
