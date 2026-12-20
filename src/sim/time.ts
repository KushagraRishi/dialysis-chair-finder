import type { Schedule, Slot } from "../types.js";

/** Shift start times in minutes after midnight: 06:00, 11:00, 16:00 and an added late shift at 21:00. */
export const SHIFT_START = [360, 660, 960, 1260] as const;
export const SHIFT_COUNT = 4;
export const DAY = 1440;
/** Calls start at 07:00 on day 0, the morning the clinics close. */
export const CALLS_START = 420;
/** A patient must be told at least this long before the slot starts. */
export const NOTICE_MIN = 120;

export function slotStart(s: Slot): number {
  return s.day * DAY + SHIFT_START[s.shift]!;
}

/** Weekday of day d, with 0 = Monday ... 6 = Sunday. */
export function weekday(weekday0: number, d: number): number {
  return (((weekday0 + d) % 7) + 7) % 7;
}

export function onSchedule(schedule: Schedule, wd: number): boolean {
  return schedule === "MWF" ? wd === 0 || wd === 2 || wd === 4 : wd === 1 || wd === 3 || wd === 5;
}

/** Last treatment day before day 0 (the closure starts before the first shift on day 0). */
export function lastTreatmentDay(schedule: Schedule, weekday0: number): number {
  for (let d = -1; d >= -7; d--) if (onSchedule(schedule, weekday(weekday0, d))) return d;
  throw new Error("unreachable");
}

/**
 * ASSUMPTION used as the main outcome: treatment counts as on time if it happens no later than
 * 3 days after the last one (the normal long weekend gap; one missed session at most).
 */
export const MAX_GAP_DAYS = 3;
export function deadlineDay(lastDay: number): number {
  return lastDay + MAX_GAP_DAYS;
}

/** The usual next session: first scheduled day from `fromDay` on, at the patient's shift. */
export function nextUsualSlot(schedule: Schedule, shift: number, weekday0: number, fromMinute: number): Slot {
  for (let d = Math.max(0, Math.floor(fromMinute / DAY)); d < 30; d++) {
    if (!onSchedule(schedule, weekday(weekday0, d))) continue;
    const s = { day: d, shift };
    if (slotStart(s) >= fromMinute) return s;
  }
  throw new Error("no usual slot found");
}

export function fmtMinute(m: number): string {
  const d = Math.floor(m / DAY);
  const r = m - d * DAY;
  const hh = String(Math.floor(r / 60)).padStart(2, "0");
  const mm = String(Math.floor(r % 60)).padStart(2, "0");
  return `day ${d} ${hh}:${mm}`;
}
