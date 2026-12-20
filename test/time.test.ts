import { describe, expect, it } from "vitest";
import { deadlineDay, lastTreatmentDay, nextUsualSlot, onSchedule, slotStart, weekday } from "../src/sim/time.js";

describe("schedules and deadlines", () => {
  it("knows MWF and TTS days", () => {
    expect([0, 1, 2, 3, 4, 5, 6].filter((d) => onSchedule("MWF", d))).toEqual([0, 2, 4]);
    expect([0, 1, 2, 3, 4, 5, 6].filter((d) => onSchedule("TTS", d))).toEqual([1, 3, 5]);
  });
  it("finds the last treatment before a Monday closure", () => {
    // Day 0 is Monday: MWF last went Friday (-3), TTS last went Saturday (-2).
    expect(lastTreatmentDay("MWF", 0)).toBe(-3);
    expect(lastTreatmentDay("TTS", 0)).toBe(-2);
    expect(deadlineDay(-3)).toBe(0);
  });
  it("every weekday gives a last treatment within the past 3 days", () => {
    for (let w = 0; w < 7; w++) for (const s of ["MWF", "TTS"] as const) {
      const d = lastTreatmentDay(s, w);
      expect(d).toBeLessThan(0);
      expect(d).toBeGreaterThanOrEqual(-3);
    }
  });
  it("wraps weekdays", () => {
    expect(weekday(6, 1)).toBe(0);
    expect(weekday(0, -1)).toBe(6);
  });
  it("gives the usual next slot after a minute", () => {
    const s = nextUsualSlot("MWF", 1, 0, 700); // Monday 11:40, shift 1 is 11:00, so Wednesday
    expect(s).toEqual({ day: 2, shift: 1 });
    expect(slotStart(s)).toBe(2 * 1440 + 660);
  });
});
