// The judge dial-in line: a judge calls the Twilio number, picks a role, and talks to the agent.
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildWorld } from "../src/sim/scenario.js";
import { Campaign } from "../src/server/campaign.js";
import { chooseRole, createApp, voiceMenu, type App } from "../src/server/app.js";

const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const sc = spec.scenarios.find((s: { id: string }) => s.id === "T1");

let app: App;
let base: string;
beforeAll(async () => {
  const c = new Campaign(buildWorld(sc, spec.defaults, clinics), { speed: 1 });
  c.seedDemoChairs();
  app = createApp(c, { publicUrl: "https://example.test", twilio: { accountSid: "AC0", authToken: "x", from: "+15550000000", phonebook: {}, validate: true } }, { validate: (sig) => sig === "good" });
  await new Promise<void>((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(() => app.server.close());

const post = (path: string, body: string, sig = "good") =>
  fetch(base + path, { method: "POST", headers: { "x-twilio-signature": sig, "content-type": "application/x-www-form-urlencoded" }, body });
const paramOf = (x: string, name: string) => x.match(new RegExp(`<Parameter name="${name}" value="([^"]*)"/>`))?.[1];

describe("menu", () => {
  it("asks for a role by keypad or speech, and falls through to the patient role", () => {
    const x = voiceMenu({ publicUrl: "https://example.test" });
    expect(x).toContain('<Gather input="dtmf speech" numDigits="1"');
    expect(x).toContain('action="https://example.test/voice/choose"');
    expect(x).toContain("press 1 or say patient");
    expect(x).toContain('<Redirect method="POST">https://example.test/voice/choose</Redirect>');
  });
  it("chooses the role from digits or words", () => {
    expect(chooseRole({ Digits: "2" })).toBe("clinic");
    expect(chooseRole({ Digits: "1" })).toBe("patient");
    expect(chooseRole({ SpeechResult: "I'm the charge nurse" })).toBe("clinic");
    expect(chooseRole({ SpeechResult: "Clinic." })).toBe("clinic");
    expect(chooseRole({ SpeechResult: "patient please" })).toBe("patient");
    expect(chooseRole({})).toBe("patient");
    expect(chooseRole({ Digits: "1", SpeechResult: "clinic" })).toBe("patient");
  });
});

describe("dial-in routes", () => {
  it("serves the menu only to signed Twilio requests", async () => {
    expect((await post("/voice", "CallSid=CAa", "bad")).status).toBe(403);
    const r = await post("/voice", "CallSid=CAa");
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("<Gather");
  });
  it("gives each caller a different role holder and connects to ConversationRelay", async () => {
    const a = await (await post("/voice/choose", "CallSid=CA1&Digits=1")).text();
    const b = await (await post("/voice/choose", "CallSid=CA2&Digits=1")).text();
    const c = await (await post("/voice/choose", "CallSid=CA3&Digits=2")).text();
    expect(a).toContain('<ConversationRelay url="wss://example.test/relay"');
    expect(paramOf(a, "kind")).toBe("patient");
    expect(paramOf(c, "kind")).toBe("clinic");
    expect(paramOf(a, "id")).not.toBe(paramOf(b, "id"));
    expect(app.campaign.patientStatus.get(paramOf(a, "id")!)).toBe("calling");
    expect(paramOf(c, "id")).toBe(app.campaign.world.open[0]!.ccn); // the one clinic left unconfirmed for a judge
  });
  it("a judge playing a due patient gets a confirmed chair", async () => {
    const x = await (await post("/voice/choose", "CallSid=CA9&Digits=1")).text();
    const id = paramOf(x, "id")!;
    const ws = new WebSocket(base.replace("http", "ws") + "/relay", { headers: { "x-twilio-signature": "good" } });
    const got: Array<{ type: string; token?: string; handoffData?: string }> = [];
    await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    ws.send(JSON.stringify({ type: "setup", sessionId: "VX9", callSid: "CA9", from: "+1", to: "+1", direction: "inbound", customParameters: { kind: "patient", id } }));
    for (const p of ["yes", "no", "I'm at home", "my daughter drives me", "yes"]) {
      const before = got.length;
      ws.send(JSON.stringify({ type: "prompt", voicePrompt: p, lang: "en-US", last: true }));
      for (let i = 0; i < 100 && got.length === before; i++) await new Promise((r) => setTimeout(r, 10));
      if (got.some((m) => m.type === "end")) break;
    }
    ws.close();
    const said = got.filter((m) => m.type === "text").map((m) => m.token).join(" ");
    expect(said).toMatch(/Your chair is confirmed at/);
    expect(app.campaign.patientStatus.get(id)).toBe("placed");
    expect(app.campaign.ledger.audit().over).toBe(0);
  });
  it("says so when every role holder has been used", () => {
    const c = new Campaign(buildWorld(sc, spec.defaults, clinics), {});
    for (const k of c.world.open) c.clinicStatus.set(k.ccn, "confirmed");
    expect(c.nextDemo("clinic")).toBeNull();
  });
});
