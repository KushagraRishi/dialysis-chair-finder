// HTTP and WebSocket server.
//   POST /voice, /voice/choose                         judge dial-in line: pick a role, then ConversationRelay
//   POST /twiml?kind=patient|clinic|callback&id=...   TwiML that connects the call to ConversationRelay
//   WS   /relay                                       ConversationRelay messages (see relay.ts)
//   POST /connect-action                              session ended: warm transfer to a person if needed
//   POST /status, /amd                                call progress and answering machine results
//   GET  /  /events  /api/state                       the live board (Server-Sent Events)
//   POST /api/call  /api/drill                        start a real call or a drill (needs BOARD_TOKEN)
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import type { Campaign } from "./campaign.js";
import { Drill } from "./drill.js";
import { RelaySession } from "./relay.js";
import type { Extractor } from "../voice/dialogs.js";

export interface Config {
  publicUrl: string; // https://... where Twilio reaches this server
  boardToken?: string;
  twilio?: {
    accountSid: string;
    authToken: string;
    from: string;
    /** Real phones in the demo: entity id -> phone number. Only these are ever dialed. */
    phonebook: Record<string, string>;
    /** A person to transfer to when a call needs one (nurse or network staff). */
    handoffPhone?: string;
    validate: boolean;
  };
  extractor?: Extractor;
}

export interface Dialer {
  call(to: string, kind: string, id: string): Promise<string>;
  voicemail(callSid: string, text: string): Promise<void>;
}

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export function twiml(cfg: Config, campaign: Campaign, kind: string, id: string): string {
  const wss = cfg.publicUrl.replace(/^http/, "ws") + "/relay";
  const greeting = RelaySession.greetingFor(campaign, kind, id);
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${xmlEscape(cfg.publicUrl + "/connect-action")}">
    <ConversationRelay url="${xmlEscape(wss)}" welcomeGreeting="${xmlEscape(greeting)}" language="en-US" interruptible="any" dtmfDetection="true" hints="dialysis,paratransit,DaVita,Fresenius">
      <Parameter name="kind" value="${xmlEscape(kind)}"/>
      <Parameter name="id" value="${xmlEscape(id)}"/>
    </ConversationRelay>
  </Connect>
</Response>`;
}

/** The dial-in menu a judge hears when calling the project's Twilio number. */
export function voiceMenu(cfg: Config): string {
  const choose = xmlEscape(cfg.publicUrl + "/voice/choose");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="dtmf speech" numDigits="1" timeout="6" speechTimeout="auto" hints="patient,clinic,nurse" action="${choose}" method="POST">
    <Say>Thanks for calling the Dialysis Chair Finder demo line. In this demo, a hurricane has closed dialysis clinics around Lake Charles, Louisiana. To play a patient whose clinic closed, press 1 or say patient. To play a clinic's charge nurse, press 2 or say clinic.</Say>
  </Gather>
  <Redirect method="POST">${choose}</Redirect>
</Response>`;
}

/** Role from the menu answer: 2 or a clinic word means clinic, anything else (or nothing) means patient. */
export function chooseRole(params: Record<string, string>): "patient" | "clinic" {
  if (params.Digits === "2") return "clinic";
  if (!params.Digits && /\b(clinic|nurse|two)\b/i.test(params.SpeechResult ?? "")) return "clinic";
  return "patient";
}

export function connectAction(cfg: Config, handoffData: string | undefined): string {
  let reason = "";
  try {
    reason = (JSON.parse(handoffData ?? "{}") as { reason?: string }).reason ?? "";
  } catch {
    reason = "";
  }
  const needsPerson = ["no chair", "not understood", "declined", "server error"].includes(reason);
  if (needsPerson && cfg.twilio?.handoffPhone) {
    return `<?xml version="1.0" encoding="UTF-8"?><Response><Say>Connecting you to a person from the kidney network now.</Say><Dial>${xmlEscape(cfg.twilio.handoffPhone)}</Dial></Response>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function form(s: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(s));
}

export interface App {
  server: Server;
  campaign: Campaign;
  drill?: Drill;
}

export function createApp(campaign: Campaign, cfg: Config, deps: { dialer?: Dialer; validate?: (sig: string, url: string, params: Record<string, string>) => boolean } = {}): App {
  const app: App = { server: undefined as unknown as Server, campaign };
  const boardHtml = readFileSync(fileURLToPath(new URL("../../public/board.html", import.meta.url)), "utf8");
  const callIndex = new Map<string, { kind: string; id: string }>();

  const send = (res: ServerResponse, code: number, type: string, text: string) => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(text);
  };
  const authed = (req: IncomingMessage) => !!cfg.boardToken && req.headers["x-board-token"] === cfg.boardToken;
  const fromTwilio = (req: IncomingMessage, params: Record<string, string>) => {
    if (!cfg.twilio?.validate || !deps.validate) return true;
    const sig = String(req.headers["x-twilio-signature"] ?? "");
    return deps.validate(sig, cfg.publicUrl + (req.url ?? ""), params);
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://local");
      const path = url.pathname;
      if (req.method === "GET" && path === "/") return send(res, 200, "text/html; charset=utf-8", boardHtml);
      if (req.method === "GET" && path === "/api/state") return send(res, 200, "application/json", JSON.stringify(state(campaign)));
      if (req.method === "GET" && path === "/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write(`data: ${JSON.stringify({ kind: "hello", summary: campaign.summary() })}\n\n`);
        const on = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
        campaign.on("event", on);
        req.on("close", () => campaign.off("event", on));
        return;
      }
      if (req.method === "POST" && path === "/voice") {
        const params = form(await body(req));
        if (!fromTwilio(req, params)) return send(res, 403, "text/plain", "bad signature");
        return send(res, 200, "text/xml", voiceMenu(cfg));
      }
      if (req.method === "POST" && path === "/voice/choose") {
        const params = form(await body(req));
        if (!fromTwilio(req, params)) return send(res, 403, "text/plain", "bad signature");
        const kind = chooseRole(params);
        const id = campaign.nextDemo(kind);
        if (!id) return send(res, 200, "text/xml", `<?xml version="1.0" encoding="UTF-8"?><Response><Say>Every ${kind} in this demo has already been called. Please try again later. Goodbye.</Say><Hangup/></Response>`);
        if (params.CallSid) callIndex.set(params.CallSid, { kind, id });
        campaign.emitEvent("note", id, `judge dialed in as ${kind}`);
        return send(res, 200, "text/xml", twiml(cfg, campaign, kind, id));
      }
      if (req.method === "POST" && path === "/twiml") {
        const params = form(await body(req));
        if (!fromTwilio(req, params)) return send(res, 403, "text/plain", "bad signature");
        const kind = url.searchParams.get("kind") ?? "";
        const id = url.searchParams.get("id") ?? "";
        if (params.CallSid) callIndex.set(params.CallSid, { kind, id });
        return send(res, 200, "text/xml", twiml(cfg, campaign, kind, id));
      }
      if (req.method === "POST" && path === "/connect-action") {
        const params = form(await body(req));
        if (!fromTwilio(req, params)) return send(res, 403, "text/plain", "bad signature");
        campaign.emitEvent("note", callIndex.get(params.CallSid ?? "")?.id ?? "call", `session ${params.SessionStatus ?? "ended"} ${params.HandoffData ?? ""}`.trim());
        return send(res, 200, "text/xml", connectAction(cfg, params.HandoffData));
      }
      if (req.method === "POST" && path === "/status") {
        const params = form(await body(req));
        if (!fromTwilio(req, params)) return send(res, 403, "text/plain", "bad signature");
        const who = callIndex.get(params.CallSid ?? "");
        const st = params.CallStatus ?? "";
        if (who && ["no-answer", "busy", "failed", "canceled"].includes(st)) {
          if (who.kind === "clinic") campaign.setClinic(who.id, "waiting", `call ${st}`);
          else campaign.setPatient(who.id, "waiting", `call ${st}; will retry`);
        }
        if (who) campaign.emitEvent("note", who.id, `call ${st}`);
        return send(res, 204, "text/plain", "");
      }
      if (req.method === "POST" && path === "/amd") {
        const params = form(await body(req));
        if (!fromTwilio(req, params)) return send(res, 403, "text/plain", "bad signature");
        const who = callIndex.get(params.CallSid ?? "");
        const by = params.AnsweredBy ?? "";
        if (who && by.startsWith("machine_end") && deps.dialer) {
          await deps.dialer.voicemail(params.CallSid!, who.kind === "clinic"
            ? "This is the kidney care line. Nearby dialysis clinics are closed after the storm. Please call us back to tell us how many extra patients you can take."
            : "This is the kidney care line calling about your dialysis. Your clinic is closed after the storm. Please call us back as soon as you can so we can give you a chair.");
          campaign.emitEvent("note", who.id, "answering machine: left a message");
          if (who.kind !== "clinic") campaign.setPatient(who.id, "waiting", "voicemail left");
        }
        return send(res, 204, "text/plain", "");
      }
      if (req.method === "POST" && path === "/api/call") {
        if (!authed(req)) return send(res, 401, "text/plain", "board token needed");
        const { kind, id } = JSON.parse((await body(req)) || "{}") as { kind?: string; id?: string };
        const to = cfg.twilio?.phonebook[id ?? ""];
        if (!deps.dialer || !to || !kind || !id) return send(res, 400, "text/plain", "this id has no demo phone");
        const sid = await deps.dialer.call(to, kind, id);
        callIndex.set(sid, { kind, id });
        if (kind === "clinic") campaign.setClinic(id, "calling");
        else campaign.setPatient(id, "calling");
        return send(res, 200, "application/json", JSON.stringify({ callSid: sid }));
      }
      if (req.method === "POST" && path === "/api/drill") {
        if (!authed(req)) return send(res, 401, "text/plain", "board token needed");
        if (app.drill) return send(res, 409, "text/plain", "a drill is already running");
        const o = JSON.parse((await body(req)) || "{}") as { speed?: number; lines?: number };
        app.drill = new Drill(campaign, { lines: Math.min(o.lines ?? 30, 30), speed: Math.min(Math.max(o.speed ?? 60, 1), 600), skip: new Set(Object.keys(cfg.twilio?.phonebook ?? {})) });
        void app.drill.run().then(() => campaign.emitEvent("note", "drill", "drill finished"));
        return send(res, 202, "application/json", JSON.stringify({ started: true }));
      }
      return send(res, 404, "text/plain", "not found");
    } catch (e) {
      return send(res, 500, "text/plain", (e as Error).message);
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://local").pathname;
    if (path !== "/relay") return socket.destroy();
    if (cfg.twilio?.validate && deps.validate) {
      const sig = String(req.headers["x-twilio-signature"] ?? "");
      // Twilio signs the WebSocket URL; accept the wss form or the https form of the same address.
      const forms = [cfg.publicUrl.replace(/^http/, "ws") + (req.url ?? ""), cfg.publicUrl + (req.url ?? "")];
      if (!forms.some((u) => deps.validate!(sig, u, {}))) {
        campaign.emitEvent("note", "relay", "refused a relay connection with a bad signature");
        return socket.destroy();
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const session = new RelaySession(campaign, (m) => ws.send(JSON.stringify(m)), cfg.extractor);
      ws.on("message", (data) => void session.handle(data.toString()));
      ws.on("close", () => session.closed());
    });
  });
  app.server = server;
  return app;
}

export function state(c: Campaign) {
  return {
    summary: c.summary(),
    patients: c.world.patients.map((p) => ({ id: p.id, name: c.firstName(p), status: c.patientStatus.get(p.id), home: c.clinic(p.homeClinic).name, assigned: c.ctx.assignments.get(p.id) ?? null })),
    clinics: c.world.open.map((k) => ({ ccn: k.ccn, name: k.name, city: k.city, status: c.clinicStatus.get(k.ccn), lat: k.lat, lon: k.lon })),
    closed: c.world.closed.map((k) => ({ ccn: k.ccn, name: k.name, city: k.city, lat: k.lat, lon: k.lon })),
    log: c.log.slice(-200),
  };
}
