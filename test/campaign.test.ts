import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildWorld } from "../src/sim/scenario.js";
import { Campaign } from "../src/server/campaign.js";
import { Drill } from "../src/server/drill.js";
import { parseZcta } from "../src/server/zcta.js";
import { deadlineDay } from "../src/sim/time.js";

const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const sc = spec.scenarios.find((s: any) => s.id === "T1");

function setup(startMinute = 420) {
  let t = 0;
  const c = new Campaign(buildWorld(sc, spec.defaults, clinics), { startMinute, clock: () => t });
  return { c, advance: (min: number) => (t += min * 60000) };
}
const confirmAll = (c: Campaign) => {
  for (const k of c.world.open) c.clinicBackend(k.ccn).confirm({ 1: [3, 3, 3, 0], 2: [3, 3, 3, 0] });
};

describe("live campaign", () => {
  it("says wait (not hand off) when a due patient has no confirmed chair yet", () => {
    const { c } = setup();
    const p = c.world.patients.find((x) => deadlineDay(x.lastTreatmentDay) <= 1)!;
    expect(c.findChair(p, "home", "own_car")).toBe("wait");
    expect(c.patientStatus.get(p.id)).toBe("held");
  });
  it("holds a patient who is not due while it is early", () => {
    const { c } = setup();
    confirmAll(c);
    const p = c.world.patients.find((x) => deadlineDay(x.lastTreatmentDay) >= 2);
    if (p) expect(c.findChair(p, "home", "own_car")).toBe("hold");
  });
  it("offers a confirmed chair in reach, and the ledger holds it", () => {
    const { c } = setup();
    confirmAll(c);
    const p = c.world.patients.find((x) => deadlineDay(x.lastTreatmentDay) <= 1)!;
    const o = c.findChair(p, "home", "family");
    expect(typeof o).toBe("object");
    if (typeof o === "object" && o) {
      expect(c.ledger.audit().over).toBe(0);
      expect(c.ctx.assignments.get(p.id)?.ccn).toBe(o.ccn);
    }
  });
  it("does not offer the same chair again after a no", () => {
    const { c } = setup();
    confirmAll(c);
    const p = c.world.patients.find((x) => deadlineDay(x.lastTreatmentDay) <= 1)!;
    const b = c.patientBackend(p.id);
    const first = b.findChair({ located: "home", ride: "own_car" });
    if (typeof first !== "object" || !first) return;
    b.decline(first);
    const second = b.findChair({ located: "home", ride: "own_car" });
    if (typeof second === "object" && second) expect(`${second.ccn}|${second.slot.day}|${second.slot.shift}`).not.toBe(`${first.ccn}|${first.slot.day}|${first.slot.shift}`);
  });
  it("places waiting patients when chairs are confirmed, and asks for a call back", () => {
    const { c } = setup();
    const due = c.world.patients.filter((x) => deadlineDay(x.lastTreatmentDay) <= 1).slice(0, 5);
    for (const p of due) c.findChair(p, "home", "own_car");
    const calls: string[] = [];
    c.on("callback", (id: string) => calls.push(id));
    confirmAll(c);
    expect(calls.length).toBeGreaterThan(0);
    for (const id of calls) expect(c.patientStatus.get(id)).toBe("offered");
  });
  it("uses a ZIP to move a patient", () => {
    const { c } = setup();
    const z = c.world.open[0]!.zip;
    const pt = c.locateZip(z)!;
    expect(Math.abs(pt.lat - c.world.open[0]!.lat)).toBeLessThan(0.5);
    expect(c.locateZip("00000")).toBeNull();
  });
  it("runs a full fast drill with no booking over confirmed chairs", async () => {
    const c = new Campaign(buildWorld(sc, spec.defaults, clinics, { patientsPerStation: 1 }), {});
    const d = new Drill(c, { lines: 30, speed: 20000 });
    await d.run();
    const s = c.summary();
    expect(s.ledger.over).toBe(0);
    expect(s.patients.waiting ?? 0).toBe(0);
    expect(s.patients.calling ?? 0).toBe(0);
    expect(s.patients.placed).toBeGreaterThan(0);
  }, 60000);
});

describe("ZIP file", () => {
  it("reads the Census gazetteer layout", () => {
    const m = parseZcta("GEOID\tALAND\tAWATER\tALAND_SQMI\tAWATER_SQMI\tINTPTLAT\tINTPTLONG\n70601\t1\t2\t3\t4\t30.2\t-93.2\n");
    expect(m.get("70601")).toEqual({ lat: 30.2, lon: -93.2 });
  });
  it("refuses a file that is not a gazetteer", () => {
    expect(() => parseZcta("a\tb\n1\t2")).toThrow();
  });
});
