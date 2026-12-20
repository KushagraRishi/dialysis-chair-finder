// Tuning uses ONLY the five "tune" scenarios. Never the held-out ones.
import { readFileSync, writeFileSync } from "node:fs";
import { buildWorld } from "../src/sim/scenario.js";
import { simulate } from "../src/sim/simulate.js";
import { DEFAULT_OURS, oursArm } from "../src/engine/policies.js";
const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const tune = spec.scenarios.filter((s: any) => s.split === "tune");
const grid = [
  { holdDays: 0, label: "never hold (holdDays 0 means hold nobody: see note)" },
  { holdDays: 1 }, { holdDays: 2 }, { holdDays: 3 }, { holdDays: 9 },
];
const lines: string[] = [];
for (const g of grid) {
  const opts = { ...DEFAULT_OURS, holdDays: g.holdDays === 0 ? 99 : g.holdDays };
  let on = 0, n = 0;
  const per: string[] = [];
  for (const sc of tune) for (const rep of [0, 1]) {
    const w = buildWorld(sc, spec.defaults, clinics, {}, rep);
    const r = simulate(w, oursArm(opts));
    on += r.onTime; n += r.patients; per.push(`${sc.id}.${rep}:${(100 * r.onTimeRate).toFixed(1)}`);
  }
  const line = `holdDays=${g.holdDays === 0 ? "none(99)" : g.holdDays} onTime ${(100 * on / n).toFixed(2)}%  ${per.join(" ")}`;
  console.log(line); lines.push(line);
}
writeFileSync("results/tuning.txt", lines.join("\n") + "\n");
