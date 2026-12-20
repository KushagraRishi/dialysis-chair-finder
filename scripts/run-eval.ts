// The reported result. Runs the 15 held-out scenarios only, with settings fixed in docs/test-plan.md.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { buildWorld, type Defaults } from "../src/sim/scenario.js";
import { DEFAULT_CALLERS, simulate } from "../src/sim/simulate.js";
import { allArms } from "../src/engine/policies.js";
import { Rng } from "../src/sim/rng.js";

const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const held = spec.scenarios.filter((s: any) => s.split === "heldout");
const ARMS = allArms().map((a) => a.name);

interface Cell { scenario: string; event: string; replicate: number; arm: string; patients: number; onTime: number; overCapacitySlots: number; overCapacityFromBookings: number; ledgerOver: number; unreached: number; reachAllMinute: number | null; rides: number; travelMedianKm: number | null }

function runSetting(label: string, overrides: Partial<Defaults>, staffCallsPerHour: number, replicates: number): Cell[] {
  const cells: Cell[] = [];
  for (const sc of held) for (let rep = 0; rep < replicates; rep++) {
    const w = buildWorld(sc, spec.defaults, clinics, overrides, rep);
    for (const arm of allArms()) {
      const r = simulate(w, arm, { ...DEFAULT_CALLERS, staffCallsPerHour });
      cells.push({ scenario: sc.id, event: sc.event, replicate: rep, arm: arm.name, patients: r.patients, onTime: r.onTime, overCapacitySlots: r.overCapacitySlots, overCapacityFromBookings: r.overCapacityFromBookings, ledgerOver: r.ledgerOver, unreached: r.unreached, reachAllMinute: r.reachAllMinute, rides: r.ridesBooked, travelMedianKm: r.travelMedianKm });
    }
    process.stderr.write(`${label} ${sc.id}.${rep} done\n`);
  }
  return cells;
}

function pooled(cells: Cell[], arm: string, scen?: Set<string>): number {
  let on = 0, n = 0;
  for (const c of cells) if (c.arm === arm && (!scen || scen.has(c.scenario))) { on += c.onTime; n += c.patients; }
  return on / n;
}

function summarize(label: string, cells: Cell[]) {
  const rates = Object.fromEntries(ARMS.map((a) => [a, pooled(cells, a)]));
  const baselines = ARMS.slice(0, 3);
  const best = baselines.reduce((b, a) => (rates[a]! > rates[b]! ? a : b));
  const ours = ARMS[4]!, b4 = ARMS[3]!;
  // Bootstrap over the 15 scenarios.
  const ids: string[] = [...new Set(cells.map((c) => c.scenario))];
  const rng = new Rng(20261220);
  const dBest: number[] = [], dB4: number[] = [];
  for (let k = 0; k < 10000; k++) {
    const pick = new Map<string, number>();
    for (let i = 0; i < ids.length; i++) { const id = ids[rng.int(0, ids.length - 1)]!; pick.set(id, (pick.get(id) ?? 0) + 1); }
    const rate = (arm: string) => { let on = 0, n = 0; for (const c of cells) { const m = pick.get(c.scenario); if (c.arm === arm && m) { on += m * c.onTime; n += m * c.patients; } } return on / n; };
    const o = rate(ours);
    dBest.push(o - rate(best)); dB4.push(o - rate(b4));
  }
  const ci = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return [s[Math.floor(0.025 * s.length)]!, s[Math.floor(0.975 * s.length)]!]; };
  const perScenario = ids.map((id) => {
    const r = Object.fromEntries(ARMS.map((a) => [a, pooled(cells, a, new Set([id]))]));
    const n = cells.filter((c) => c.scenario === id && c.arm === ours).reduce((s, c) => s + c.patients, 0);
    return { id, event: cells.find((c) => c.scenario === id)!.event, patients: n, rates: r };
  });
  return {
    label,
    patients: cells.filter((c) => c.arm === ours).reduce((s, c) => s + c.patients, 0),
    runs: cells.filter((c) => c.arm === ours).length,
    rates,
    bestBaseline: best,
    oursMinusBest: rates[ours]! - rates[best]!,
    oursMinusBestCI95: ci(dBest),
    oursMinusB4: rates[ours]! - rates[b4]!,
    oursMinusB4CI95: ci(dB4),
    oursLedgerOver: cells.filter((c) => c.arm === ours).reduce((s, c) => s + c.ledgerOver, 0),
    oursOverCapacitySlots: cells.filter((c) => c.arm === ours).reduce((s, c) => s + c.overCapacitySlots, 0),
    overCapacitySlotsByArm: Object.fromEntries(ARMS.map((a) => [a, cells.filter((c) => c.arm === a).reduce((s, c) => s + c.overCapacitySlots, 0)])),
    overCapacityFromBookingsByArm: Object.fromEntries(ARMS.map((a) => [a, cells.filter((c) => c.arm === a).reduce((s, c) => s + c.overCapacityFromBookings, 0)])),
    nearestOpenRates: { B1: rates[ARMS[0]!], B4: rates[b4] },
    perScenario,
  };
}

mkdirSync("results", { recursive: true });
const main = runSetting("main", {}, 15, 5);
const out: any = { generated: new Date().toISOString(), plan: "docs/test-plan.md (with Amendment 1)", main: summarize("staff 15 calls/h, 4 patients per station, 5 replicates", main), sweeps: [] as any[] };
for (const [label, ov, rate] of [["staff 10 calls/h", {}, 10], ["staff 20 calls/h", {}, 20], ["3 patients per station", { patientsPerStation: 3 }, 15], ["5 patients per station", { patientsPerStation: 5 }, 15]] as const) {
  out.sweeps.push(summarize(label, runSetting(label, ov, rate, 2)));
}
writeFileSync("results/heldout.json", JSON.stringify(out, null, 1) + "\n");
writeFileSync("results/heldout-cells.json", JSON.stringify(main) + "\n");
const pct = (x: number) => (100 * x).toFixed(1);
const m = out.main;
const lines = [
  `Held-out result (${m.runs} runs, ${m.patients} simulated patients, 15 scenarios x 5 replicates)`,
  ...ARMS.map((a) => `  ${a.padEnd(34)} ${pct(m.rates[a])}% on time`),
  `  OURS minus best of B1 to B3 (${m.bestBaseline}): ${pct(m.oursMinusBest)} points, 95% range ${pct(m.oursMinusBestCI95[0])} to ${pct(m.oursMinusBestCI95[1])}`,
  `  OURS minus B4 (calls alone): ${pct(m.oursMinusB4)} points, 95% range ${pct(m.oursMinusB4CI95[0])} to ${pct(m.oursMinusB4CI95[1])}`,
  `  OURS bookings over confirmed chairs: ${m.oursLedgerOver}`,
  `  Slots where booked patients alone exceeded real chairs: ${ARMS.map((a) => `${a.split(" ")[0]} ${m.overCapacityFromBookingsByArm[a]}`).join(", ")}`,
  `  Slots where more people came than chairs (walk-ins included): ${ARMS.map((a) => `${a.split(" ")[0]} ${m.overCapacitySlotsByArm[a]}`).join(", ")}`,
  ...out.sweeps.map((s: any) => `  sweep ${s.label}: OURS ${pct(s.rates[ARMS[4]!])}%, best baseline ${pct(s.rates[s.bestBaseline])}%, gap ${pct(s.oursMinusBest)} (${pct(s.oursMinusBestCI95[0])} to ${pct(s.oursMinusBestCI95[1])}), vs B4 ${pct(s.oursMinusB4)}`),
];
writeFileSync("results/heldout.txt", lines.join("\n") + "\n");
console.log(lines.join("\n"));
