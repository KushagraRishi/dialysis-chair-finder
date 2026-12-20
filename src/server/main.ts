// Start the server. Settings come from environment variables (see .env.example).
// Without Twilio settings it still runs: the board and the drill robot work, and no phone is dialed.
import { readFileSync } from "node:fs";
import twilio from "twilio";
import { buildWorld } from "../sim/scenario.js";
import { Campaign } from "./campaign.js";
import { createApp, type Config, type Dialer } from "./app.js";
import { loadZcta } from "./zcta.js";
import { claudeExtractor, helperWanted, DEFAULT_MODEL } from "../voice/llm.js";

const env = process.env;
const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const scenarioId = env.SCENARIO ?? "T1";
const sc = spec.scenarios.find((s: { id: string }) => s.id === scenarioId);
if (!sc) throw new Error(`no scenario ${scenarioId}`);
const world = buildWorld(sc, spec.defaults, clinics);
const campaign = new Campaign(world, { speed: Number(env.SPEED ?? 1) });
campaign.zipLookup = loadZcta();
// DEMO_LINE=on: judges dial the Twilio number (its voice webhook is PUBLIC_URL/voice) and play a role.
if ((env.DEMO_LINE ?? "").toLowerCase() === "on") console.log(`Demo line on: ${campaign.seedDemoChairs()} clinics have confirmed chairs; point the number's voice webhook at ${(env.PUBLIC_URL ?? "").replace(/\/$/, "")}/voice`);

// Demo phones: DEMO_PATIENT_PHONE plays the first patient, DEMO_CLINIC_PHONE plays the nearest open clinic.
const phonebook: Record<string, string> = {};
const demoPatient = world.patients[0]!;
if (env.DEMO_PATIENT_PHONE) phonebook[demoPatient.id] = env.DEMO_PATIENT_PHONE;
if (env.DEMO_CLINIC_PHONE) phonebook[world.open[0]!.ccn] = env.DEMO_CLINIC_PHONE;

const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${env.PORT ?? 8080}`).replace(/\/$/, "");
const haveTwilio = !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM);
const cfg: Config = {
  publicUrl,
  boardToken: env.BOARD_TOKEN,
  twilio: haveTwilio
    ? { accountSid: env.TWILIO_ACCOUNT_SID!, authToken: env.TWILIO_AUTH_TOKEN!, from: env.TWILIO_FROM!, phonebook, handoffPhone: env.HANDOFF_PHONE, validate: env.VALIDATE_TWILIO !== "false" }
    : undefined,
  // Claude reads free answers the fixed parsers cannot (see src/voice/llm.ts). It never assigns a chair.
  extractor: helperWanted(env) ? claudeExtractor({ model: env.CLAUDE_MODEL || DEFAULT_MODEL }) : undefined,
};
console.log(cfg.extractor ? `Claude helper on (${env.CLAUDE_MODEL || DEFAULT_MODEL})` : "Claude helper off: fixed parsers only");

let dialer: Dialer | undefined;
if (haveTwilio) {
  const client = twilio(env.TWILIO_ACCOUNT_SID!, env.TWILIO_AUTH_TOKEN!);
  dialer = {
    async call(to, kind, id) {
      const call = await client.calls.create({
        to,
        from: env.TWILIO_FROM!,
        url: `${publicUrl}/twiml?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`,
        statusCallback: `${publicUrl}/status`,
        statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
        machineDetection: "DetectMessageEnd",
        asyncAmd: "true",
        asyncAmdStatusCallback: `${publicUrl}/amd`,
        timeout: 30,
      });
      return call.sid;
    },
    async voicemail(callSid, text) {
      await client.calls(callSid).update({ twiml: `<Response><Say>${text}</Say><Hangup/></Response>` });
    },
  };
}

const app = createApp(campaign, cfg, {
  dialer,
  validate: haveTwilio ? (sig, url, params) => twilio.validateRequest(env.TWILIO_AUTH_TOKEN!, sig, url, params) : undefined,
});
const port = Number(env.PORT ?? 8080);
app.server.listen(port, () => {
  console.log(`Dialysis Chair Finder on ${publicUrl} (port ${port})`);
  console.log(`Scenario ${world.id}: ${world.event}. ${world.closed.length} clinics closed, ${world.open.length} open nearby, ${world.patients.length} patients.`);
  console.log(haveTwilio ? `Twilio on. Demo phones: ${Object.keys(phonebook).length}.` : "Twilio off (no TWILIO_* settings). Board and drill only.");
  if (!env.BOARD_TOKEN) console.log("BOARD_TOKEN not set: calls and drills cannot be started from the board.");
});
