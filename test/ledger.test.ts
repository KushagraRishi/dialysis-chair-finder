import { describe, expect, it } from "vitest";
import { ChairLedger, OverCapacityError } from "../src/engine/ledger.js";

describe("chair ledger", () => {
  const extra = [[2, 0, 1, 0], [1, 1, 1, 3]];
  it("never lets reservations exceed what a clinic confirmed", () => {
    const l = new ChairLedger();
    l.confirm("A", extra, 100);
    l.reserve("A", { day: 0, shift: 0 }, "p1", 100);
    l.reserve("A", { day: 0, shift: 0 }, "p2", 100);
    expect(() => l.reserve("A", { day: 0, shift: 0 }, "p3", 100)).toThrow(OverCapacityError);
    expect(l.audit().over).toBe(0);
  });
  it("hides chairs confirmed after the decision time", () => {
    const l = new ChairLedger();
    l.confirm("A", extra, 500);
    expect(l.remaining("A", { day: 0, shift: 0 }, 499)).toBe(0);
    expect(l.isConfirmed("A", 499)).toBe(false);
    expect(() => l.reserve("A", { day: 0, shift: 0 }, "p1", 499)).toThrow(OverCapacityError);
    expect(l.remaining("A", { day: 0, shift: 0 }, 500)).toBe(2);
  });
  it("refuses a zero-chair shift and an unknown clinic", () => {
    const l = new ChairLedger();
    l.confirm("A", extra, 0);
    expect(() => l.reserve("A", { day: 0, shift: 1 }, "p1", 0)).toThrow(OverCapacityError);
    expect(() => l.reserve("B", { day: 0, shift: 0 }, "p1", 0)).toThrow(OverCapacityError);
  });
  it("refuses a double booking of the same patient in one slot", () => {
    const l = new ChairLedger();
    l.confirm("A", extra, 0);
    l.reserve("A", { day: 1, shift: 3 }, "p1", 0);
    expect(() => l.reserve("A", { day: 1, shift: 3 }, "p1", 0)).toThrow(OverCapacityError);
  });
  it("frees a chair on release", () => {
    const l = new ChairLedger();
    l.confirm("A", extra, 0);
    l.reserve("A", { day: 0, shift: 2 }, "p1", 0);
    expect(l.remaining("A", { day: 0, shift: 2 }, 0)).toBe(0);
    l.release("A", { day: 0, shift: 2 }, "p1");
    expect(l.remaining("A", { day: 0, shift: 2 }, 0)).toBe(1);
  });
  it("lists open slots in time order from a minute on", () => {
    const l = new ChairLedger();
    l.confirm("A", extra, 0);
    const s = l.openSlots("A", 0, 700, 2);
    expect(s.map((x) => `${x.day}.${x.shift}`)).toEqual(["0.2", "1.0", "1.1", "1.2", "1.3"]);
  });
});
