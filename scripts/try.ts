import { readFileSync } from "node:fs";
import { buildWorld } from "../src/sim/scenario.js";
import { simulate } from "../src/sim/simulate.js";
import { allArms } from "../src/engine/policies.js";
const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const id = process.argv[2] ?? "T1";
const sc = spec.scenarios.find((s: any) => s.id === id);
const w = buildWorld(sc, spec.defaults, clinics);
console.log(id, "closed", w.closed.length, "open", w.open.length, "patients", w.patients.length, "weekday0", w.weekday0);
for (const arm of allArms()) {
  const t0 = Date.now();
  const r = simulate(w, arm);
  console.log(arm.name.padEnd(34), "onTime", (100 * r.onTimeRate).toFixed(1).padStart(5) + "%", "over", r.overCapacitySlots, "ledgerOver", r.ledgerOver, "unreached", r.unreached, "reachAll", r.reachAllMinute?.toFixed(0), "calls", r.callsPlaced, "rides", r.ridesBooked, "med km", r.travelMedianKm?.toFixed(1), `${Date.now() - t0}ms`);
}
