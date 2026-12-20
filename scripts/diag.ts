import { readFileSync } from "node:fs";
import { buildWorld } from "../src/sim/scenario.js";
import { simulate } from "../src/sim/simulate.js";
import { allArms } from "../src/engine/policies.js";
import { deadlineDay } from "../src/sim/time.js";
const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
for (const id of process.argv.slice(2)) {
  const sc = spec.scenarios.find((s: any) => s.id === id);
  if (sc.split !== "tune") throw new Error("diagnostics only on tuning scenarios");
  const w = buildWorld(sc, spec.defaults, clinics);
  const cap = w.open.reduce((s, c) => s + w.truth.get(c.ccn)!.extra.slice(0, 3).flat().reduce((a, b) => a + b, 0), 0);
  const byDl: Record<number, number> = {};
  for (const p of w.patients) byDl[deadlineDay(p.lastTreatmentDay)] = (byDl[deadlineDay(p.lastTreatmentDay)] ?? 0) + 1;
  console.log(`\n${id} patients ${w.patients.length} weekday0 ${w.weekday0} deadlines ${JSON.stringify(byDl)} extra chairs days0-2 ${cap} ridesPerDay ${w.ridesPerDay}`);
  for (const arm of allArms()) {
    const r = simulate(w, arm);
    const o = r.outcomes;
    const reached = o.filter((x) => x.reachedAt !== null).length;
    const told = o.filter((x) => x.told).length;
    const toldOnTimeSlot = o.filter((x) => x.told && x.told.slot.day <= deadlineDay(w.patients.find((p) => p.id === x.id)!.lastTreatmentDay)).length;
    const treated = o.filter((x) => x.treatedAt !== null).length;
    const self = o.filter((x) => x.selfDirected).length;
    const selfOk = o.filter((x) => x.selfDirected && x.onTime).length;
    console.log(arm.name.padEnd(32), `reached ${reached} told ${told} toldOnTimeSlot ${toldOnTimeSlot} treated ${treated} onTime ${r.onTime} self ${self}/${selfOk} reachAll ${r.reachAllMinute?.toFixed(0)}`);
  }
}
