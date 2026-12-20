// npm run drill -- T1      Runs the drill robot on one scenario with no phone calls and prints what happened.
import { readFileSync } from "node:fs";
import { buildWorld } from "../src/sim/scenario.js";
import { Campaign } from "../src/server/campaign.js";
import { Drill } from "../src/server/drill.js";

const id = process.argv[2] ?? "T1";
const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const sc = spec.scenarios.find((s: { id: string }) => s.id === id);
if (!sc) throw new Error(`no scenario ${id}; see scenarios/spec.json`);
const c = new Campaign(buildWorld(sc, spec.defaults, clinics), {});
console.log(`${sc.event}: ${c.world.closed.length} clinics closed, ${c.world.open.length} open nearby, ${c.world.patients.length} patients.`);
const d = new Drill(c, { lines: 30, speed: 20000 });
await d.run();
const s = c.summary();
console.log("Patients:", s.patients);
console.log("Clinics:", s.clinics);
console.log(`Bookings over confirmed chairs: ${s.ledger.over}`);
console.log("\nFirst patient call, word for word:");
const first = c.world.patients.find((p) => d.transcript.some((l) => l.startsWith(p.id + " caller")));
if (first) for (const l of d.transcript.filter((l) => l.startsWith(first.id + " "))) console.log("  " + l.slice(first.id.length + 1));
