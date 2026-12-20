import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildWorld } from "../src/sim/scenario.js";
import { simulate } from "../src/sim/simulate.js";
import { allArms } from "../src/engine/policies.js";
import { deadlineDay } from "../src/sim/time.js";

const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const t1 = spec.scenarios.find((s: any) => s.id === "T1");

describe("simulation", () => {
  const w = buildWorld(t1, spec.defaults, clinics);
  const results = allArms().map((a) => simulate(w, a));

  it("builds the same world from the same seed", () => {
    const w2 = buildWorld(t1, spec.defaults, clinics);
    expect(w2.patients.map((p) => [p.id, p.lat, p.ride, p.answerProb])).toEqual(w.patients.map((p) => [p.id, p.lat, p.ride, p.answerProb]));
    expect([...w2.truth.values()]).toEqual([...w.truth.values()]);
  });
  it("gives a different world for another replicate", () => {
    const w3 = buildWorld(t1, spec.defaults, clinics, {}, 1);
    expect(w3.patients.map((p) => p.answerProb)).not.toEqual(w.patients.map((p) => p.answerProb));
  });
  it("only closes clinics in the scenario's counties", () => {
    const counties = new Set(t1.areas.map((a: any) => `${a.state}|${a.county}`));
    for (const c of w.closed) expect(counties.has(`${c.state}|${c.county.toUpperCase()}`)).toBe(true);
    for (const c of w.open) expect(w.closed.some((k) => k.ccn === c.ccn)).toBe(false);
  });
  it("is deterministic", () => {
    const again = simulate(w, allArms()[4]!);
    expect(again.onTime).toBe(results[4]!.onTime);
    expect(again.callsPlaced).toBe(results[4]!.callsPlaced);
  });
  it("arms that use the ledger never book over confirmed chairs", () => {
    expect(results[2]!.ledgerOver).toBe(0);
    expect(results[4]!.ledgerOver).toBe(0);
  });
  it("every arm reaches exactly the same patients (fair call outcomes)", () => {
    // Same keyed draws: a patient answers attempt k in every arm or in none. With 3 attempts and the
    // same contact rule, the set of reached patients must match across arms.
    const sets = results.map((r) => r.outcomes.filter((o) => o.reachedAt !== null).map((o) => o.id).sort().join(","));
    for (const s of sets) expect(s).toBe(sets[0]);
  });
  it("the agent reaches everyone sooner than three staff", () => {
    expect(results[3]!.reachAllMinute!).toBeLessThan(results[0]!.reachAllMinute!);
    expect(results[4]!.reachAllMinute!).toBeLessThan(results[2]!.reachAllMinute!);
  });
  it("on time means treated no later than 3 days after the last session", () => {
    for (const r of results) for (const o of r.outcomes) {
      const p = w.patients.find((x) => x.id === o.id)!;
      if (o.onTime) expect(Math.floor(o.treatedAt! / 1440)).toBeLessThanOrEqual(deadlineDay(p.lastTreatmentDay));
    }
  });
  it("never tells a patient a slot that starts before they were told", () => {
    for (const r of results) for (const o of r.outcomes) if (o.told && o.treatedAt !== null && !o.selfDirected) {
      expect(o.treatedAt).toBeGreaterThanOrEqual(o.told.toldAt);
    }
  });
  it("a ride is only booked by the arms that plan rides", () => {
    expect(results[0]!.ridesBooked).toBe(0);
    expect(results[3]!.ridesBooked).toBe(0);
  });
});

describe("capacity", () => {
  it("arms that book from the ledger never send more booked patients than a slot's real chairs", () => {
    for (const id of ["T1", "T3", "T5"]) {
      const w = buildWorld(spec.scenarios.find((s: any) => s.id === id), spec.defaults, clinics);
      const r = allArms();
      expect(simulate(w, r[2]!).overCapacityFromBookings).toBe(0);
      expect(simulate(w, r[4]!).overCapacityFromBookings).toBe(0);
    }
  }, 60000);
});
