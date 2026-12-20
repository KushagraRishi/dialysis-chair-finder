import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildWorld } from "../src/sim/scenario.js";
import { Campaign } from "../src/server/campaign.js";
import { connectAction, createApp, twiml, type App } from "../src/server/app.js";

const clinics = JSON.parse(readFileSync("data/clinics.json", "utf8"));
const spec = JSON.parse(readFileSync("scenarios/spec.json", "utf8"));
const sc = spec.scenarios.find((s: any) => s.id === "T1");

let app: App;
let base: string;
const dialed: string[] = [];
beforeAll(async () => {
  const c = new Campaign(buildWorld(sc, spec.defaults, clinics), { speed: 1 });
  app = createApp(c, {
    publicUrl: "https://example.test",
    boardToken: "secret",
    twilio: { accountSid: "AC0", authToken: "x", from: "+15550000000", phonebook: { [c.world.patients[0]!.id]: "+15551112222" }, validate: true },
  }, {
    dialer: { call: async (to, kind, id) => { dialed.push(`${to} ${kind} ${id}`); return "CA123"; }, voicemail: async () => {} },
    validate: (sig) => sig === "good",
  });
  await new Promise<void>((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(() => app.server.close());

/** Act as Twilio ConversationRelay: open the socket, send setup and prompts, collect replies. */
async function relay(kind: string, id: string, prompts: string[]): Promise<Array<{ type: string; token?: string; handoffData?: string }>> {
  const ws = new WebSocket(base.replace("http", "ws") + "/relay", { headers: { "x-twilio-signature": "good" } });
  const got: Array<{ type: string; token?: string; handoffData?: string }> = [];
  await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
  ws.on("message", (d) => got.push(JSON.parse(d.toString())));
  ws.send(JSON.stringify({ type: "setup", sessionId: "VX1", callSid: "CA1", from: "+1", to: "+1", direction: "outbound-api", customParameters: { kind, id } }));
  for (const p of prompts) {
    const before = got.length;
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: p, lang: "en-US", last: true }));
    for (let i = 0; i < 100 && got.length === before; i++) await new Promise((r) => setTimeout(r, 10));
    if (got.some((m) => m.type === "end")) break;
  }
  ws.close();
  return got;
}

describe("server", () => {
  it("serves TwiML that connects to ConversationRelay with the greeting and parameters", async () => {
    const id = app.campaign.world.patients[1]!.id;
    const r = await fetch(`${base}/twiml?kind=patient&id=${id}`, { method: "POST", headers: { "x-twilio-signature": "good", "content-type": "application/x-www-form-urlencoded" }, body: "CallSid=CA9" });
    const x = await r.text();
    expect(r.status).toBe(200);
    expect(x).toContain('<ConversationRelay url="wss://example.test/relay"');
    expect(x).toContain(`<Parameter name="id" value="${id}"/>`);
    expect(x).toContain('dtmfDetection="true"');
    expect(x).toMatch(/welcomeGreeting="Hello, this is the kidney care line/);
    expect(x).toContain('<Connect action="https://example.test/connect-action">');
  });
  it("rejects webhooks without a valid Twilio signature", async () => {
    const r = await fetch(`${base}/twiml?kind=patient&id=x`, { method: "POST", headers: { "x-twilio-signature": "bad" }, body: "" });
    expect(r.status).toBe(403);
  });
  it("refuses a relay socket without a valid signature", async () => {
    const ws = new WebSocket(base.replace("http", "ws") + "/relay", { headers: { "x-twilio-signature": "bad" } });
    const outcome = await new Promise((r) => { ws.on("open", () => r("open")); ws.on("error", () => r("refused")); ws.on("close", () => r("refused")); });
    expect(outcome).toBe("refused");
  });
  it("runs a clinic call over the relay and confirms chairs in the ledger", async () => {
    const ccn = app.campaign.world.open[2]!.ccn;
    const got = await relay("clinic", ccn, ["yes we're open", "four, two and six", "none", "three each shift", "two", "yes"]);
    expect(got.filter((m) => m.type === "text").every((m) => typeof m.token === "string")).toBe(true);
    expect(got.at(-1)!.type).toBe("end");
    expect(JSON.parse(got.at(-1)!.handoffData!).reason).toBe("capacity confirmed");
    expect(app.campaign.clinicStatus.get(ccn)).toBe("confirmed");
    expect(app.campaign.ledger.isConfirmed(ccn, app.campaign.now())).toBe(true);
  });
  it("sends a caller in danger to 911 over the relay", async () => {
    const id = app.campaign.world.patients[2]!.id;
    const got = await relay("patient", id, ["yes", "I have chest pain"]);
    const texts = got.filter((m) => m.type === "text").map((m) => m.token).join(" ");
    expect(texts).toContain("call 9 1 1");
    expect(JSON.parse(got.at(-1)!.handoffData!).reason).toBe("danger");
    expect(app.campaign.patientStatus.get(id)).toBe("danger");
  });
  it("transfers to a person only when the call needs one", () => {
    const cfg = { publicUrl: "https://e.test", twilio: { accountSid: "", authToken: "", from: "", phonebook: {}, handoffPhone: "+15559990000", validate: false } };
    expect(connectAction(cfg, JSON.stringify({ reason: "no chair" }))).toContain("<Dial>+15559990000</Dial>");
    expect(connectAction(cfg, JSON.stringify({ reason: "chair confirmed" }))).toContain("<Hangup/>");
    expect(connectAction(cfg, "not json")).toContain("<Hangup/>");
  });
  it("escapes text placed in TwiML", () => {
    const x = twiml({ publicUrl: 'https://e.test/?a=1&b="2"' }, app.campaign, "clinic", app.campaign.world.open[0]!.ccn);
    expect(x).toContain("a=1&amp;b=&quot;2&quot;");
  });
  it("only dials numbers in the phonebook, and only with the board token", async () => {
    const id = app.campaign.world.patients[0]!.id;
    const no = await fetch(`${base}/api/call`, { method: "POST", body: JSON.stringify({ kind: "patient", id }) });
    expect(no.status).toBe(401);
    const other = await fetch(`${base}/api/call`, { method: "POST", headers: { "x-board-token": "secret" }, body: JSON.stringify({ kind: "patient", id: app.campaign.world.patients[5]!.id }) });
    expect(other.status).toBe(400);
    const ok = await fetch(`${base}/api/call`, { method: "POST", headers: { "x-board-token": "secret" }, body: JSON.stringify({ kind: "patient", id }) });
    expect(ok.status).toBe(200);
    expect(dialed).toEqual([`+15551112222 patient ${id}`]);
  });
  it("serves the board and its state", async () => {
    expect((await fetch(base + "/")).status).toBe(200);
    const s = await (await fetch(base + "/api/state")).json();
    expect(s.patients.length).toBe(app.campaign.world.patients.length);
    expect(s.summary.ledger.over).toBe(0);
  });
});
