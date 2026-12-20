// npm run talk -- patient    (or: clinic)
// You play the person who answers; type what you would say. Digits like "1" act as keypad presses.
// This uses the same relay code Twilio talks to, with chairs confirmed at every nearby clinic first.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { buildWorld } from "../src/sim/scenario.js";
import { Campaign } from "../src/server/campaign.js";
import { RelaySession } from "../src/server/relay.js";
import { deadlineDay } from "../src/sim/time.js";
import { claudeExtractor, helperWanted } from "../src/voice/llm.js";

const kind = process.argv[2] === "clinic" ? "clinic" : "patient";
const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const c = new Campaign(buildWorld(spec.scenarios.find((s: { id: string }) => s.id === (process.argv[3] ?? "T1")), spec.defaults, clinics), {});
if (kind === "patient") for (const k of c.world.open.slice(1)) c.clinicBackend(k.ccn).confirm({ 1: [2, 2, 2, 0], 2: [2, 2, 2, 2] });
const who = kind === "patient" ? c.world.patients.find((p) => deadlineDay(p.lastTreatmentDay) <= 1)!.id : c.world.open[0]!.ccn;
let ended = false;
const s = new RelaySession(c, (m) => {
  if (m.type === "text") console.log(`\nAGENT: ${m.token}`);
  else { ended = true; console.log(`\n[call ended: ${m.handoffData}]`); }
}, helperWanted(process.env) ? claudeExtractor({ model: process.env.CLAUDE_MODEL || undefined }) : {});
console.log(`\nAGENT: ${RelaySession.greetingFor(c, kind, who)}`);
await s.handle(JSON.stringify({ type: "setup", callSid: "TALK", customParameters: { kind, id: who } }));
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
process.stdout.write("\nYOU: ");
for await (const raw of rl) {
  const line = raw.trim();
  if (process.stdin.isTTY === false || !process.stdin.isTTY) console.log(line);
  if (/^[0-9*#]$/.test(line)) await s.handle(JSON.stringify({ type: "dtmf", digit: line }));
  else await s.handle(JSON.stringify({ type: "prompt", voicePrompt: line, last: true }));
  if (ended) break;
  process.stdout.write("\nYOU: ");
}
rl.close();
