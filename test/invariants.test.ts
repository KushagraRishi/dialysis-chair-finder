// Invariants that must hold for every scenario, every method and many random inputs.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildWorld, maxTravel } from "../src/sim/scenario.js";
import { simulate } from "../src/sim/simulate.js";
import { allArms } from "../src/engine/policies.js";
import { ChairLedger, OverCapacityError } from "../src/engine/ledger.js";
import { haversineKm, roadKm } from "../src/sim/geo.js";
import { deadlineDay, DAY } from "../src/sim/time.js";

const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));

// ---------------------------------------------------------------- every scenario's world (structure only, no outcomes)
const ALL: Array<[string, any]> = spec.scenarios.map((s: any) => [s.id, s]);
describe.each(ALL)("scenario %s", (_id, sc) => {
  const w = buildWorld(sc, spec.defaults, clinics);
  it("closes at least one clinic, all inside its listed areas", () => {
    expect(w.closed.length).toBeGreaterThan(0);
    for (const c of w.closed) expect(sc.areas.some((a: any) => a.state === c.state && (a.county === "*" || a.county === c.county.toUpperCase()))).toBe(true);
  });
  it("keeps closed and open clinics apart", () => {
    const closed = new Set(w.closed.map((c) => c.ccn));
    for (const c of w.open) expect(closed.has(c.ccn)).toBe(false);
  });
  it("only lists open clinics within the radius of a closed one", () => {
    for (const c of w.open) expect(w.closed.some((k) => haversineKm(c.lat, c.lon, k.lat, k.lon) <= w.params.candidateRadiusKm)).toBe(true);
  });
  it("gives every open clinic whole, non-negative spare chairs for every day and shift", () => {
    for (const c of w.open) {
      const t = w.truth.get(c.ccn)!;
      expect(t.open).toBe(true);
      expect(t.extra.length).toBe(w.days);
      for (const row of t.extra) for (const n of row) expect(Number.isInteger(n) && n >= 0).toBe(true);
    }
  });
  it("never offers more extra chairs on a day shift than the clinic has stations", () => {
    for (const c of w.open) for (const row of w.truth.get(c.ccn)!.extra) for (const n of row.slice(0, 3)) expect(n).toBeLessThanOrEqual(c.stations);
  });
  it("makes the right number of patients, each of a closed clinic", () => {
    const want = w.closed.reduce((s, c) => s + Math.round(c.stations * w.params.patientsPerStation), 0);
    expect(w.patients.length).toBe(want);
    const closed = new Set(w.closed.map((c) => c.ccn));
    for (const p of w.patients) expect(closed.has(p.homeClinic)).toBe(true);
  });
  it("gives every patient a last session 1 to 3 days ago and a deadline no later than day 2", () => {
    for (const p of w.patients) {
      expect(p.lastTreatmentDay).toBeGreaterThanOrEqual(-3);
      expect(p.lastTreatmentDay).toBeLessThanOrEqual(-1);
      expect(deadlineDay(p.lastTreatmentDay)).toBeLessThanOrEqual(2);
    }
  });
  it("keeps answer chances between 0 and 1", () => {
    for (const p of w.patients) {
      expect(p.answerProb).toBeGreaterThan(0);
      expect(p.answerProb).toBeLessThan(1);
      expect(p.contactProb).toBeGreaterThanOrEqual(0);
    }
  });
  it("is rebuilt exactly from its seed", () => {
    const again = buildWorld(sc, spec.defaults, clinics);
    expect(again.closed.map((c) => c.ccn)).toEqual(w.closed.map((c) => c.ccn));
    expect(again.patients.length).toBe(w.patients.length);
    expect(again.patients.at(-1)).toEqual(w.patients.at(-1));
  });
  it("has unique patient ids", () => {
    expect(new Set(w.patients.map((p) => p.id)).size).toBe(w.patients.length);
  });
});

// ---------------------------------------------------------------- every method on every tuning scenario
const tune = spec.scenarios.filter((s: any) => s.split === "tune");
const ARMS = allArms();
const TUNE: Array<[string, any]> = tune.map((s: any) => [s.id, s]);
describe.each(TUNE)("tuning scenario %s", (_id, sc) => {
  const w = buildWorld(sc, spec.defaults, clinics, { patientsPerStation: 2 });
  describe.each(ARMS.map((a) => [a.name, a]))("%s", (_n, arm) => {
    const r = simulate(w, arm);
    const byId = new Map(w.patients.map((p) => [p.id, p]));
    it("reports one outcome per patient", () => {
      expect(r.outcomes.length).toBe(w.patients.length);
      expect(new Set(r.outcomes.map((o) => o.id)).size).toBe(w.patients.length);
    });
    it("counts on time correctly", () => {
      for (const o of r.outcomes) {
        if (o.treatedAt === null) expect(o.onTime).toBe(false);
        else expect(o.onTime).toBe(Math.floor(o.treatedAt / DAY) <= deadlineDay(byId.get(o.id)!.lastTreatmentDay));
      }
      expect(r.onTime).toBe(r.outcomes.filter((o) => o.onTime).length);
    });
    it("treats people only at open clinics they can reach (or with a booked ride)", () => {
      const open = new Map(w.open.map((c) => [c.ccn, c]));
      for (const o of r.outcomes) {
        if (!o.treatedCcn) continue;
        const c = open.get(o.treatedCcn);
        expect(c).toBeDefined();
        const p = byId.get(o.id)!;
        if (!o.told?.rideBooked) expect(roadKm(p.lat, p.lon, c!.lat, c!.lon)).toBeLessThanOrEqual(maxTravel(p) + 1e-9);
      }
    });
    it("never books past what clinics confirmed", () => {
      expect(r.ledgerOver).toBe(0);
    });
    it("never treats a told patient before they were told", () => {
      for (const o of r.outcomes) if (o.told && !o.selfDirected && o.treatedAt !== null) expect(o.treatedAt).toBeGreaterThanOrEqual(o.told.toldAt);
    });
  });
});

// ---------------------------------------------------------------- the ledger under random use
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
describe("chair ledger under random use", () => {
  it.each(Array.from({ length: 200 }, (_, i) => i))("random sequence %i never goes over and stays consistent", (seed) => {
    const rnd = lcg(seed + 1);
    const l = new ChairLedger();
    const extra = Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => Math.floor(rnd() * 3)));
    l.confirm("A", extra, 0);
    const held = new Map<string, { day: number; shift: number }>();
    for (let k = 0; k < 40; k++) {
      const slot = { day: Math.floor(rnd() * 3), shift: Math.floor(rnd() * 4) };
      const pid = `p${Math.floor(rnd() * 12)}`;
      if (rnd() < 0.7) {
        const before = l.remaining("A", slot, 0);
        try {
          l.reserve("A", slot, pid, 0);
          expect(before).toBeGreaterThan(0);
          held.set(`${pid}|${slot.day}|${slot.shift}`, slot);
        } catch (e) {
          expect(e).toBeInstanceOf(OverCapacityError);
        }
      } else {
        const key = [...held.keys()][Math.floor(rnd() * Math.max(1, held.size))];
        if (key) {
          const [p, d, s] = key.split("|");
          l.release("A", { day: Number(d), shift: Number(s) }, p!);
          held.delete(key);
        }
      }
      for (let d = 0; d < 3; d++) for (let s = 0; s < 4; s++) {
        const used = [...held.values()].filter((x) => x.day === d && x.shift === s).length;
        expect(l.remaining("A", { day: d, shift: s }, 0)).toBe(extra[d]![s]! - used);
      }
    }
    expect(l.audit().over).toBe(0);
  });
});
