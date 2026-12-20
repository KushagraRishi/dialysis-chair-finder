// One ConversationRelay session. Twilio does speech to text and text to speech; this code gets
// {type:"setup"|"prompt"|"dtmf"|"interrupt"|"error"} messages and answers with {type:"text"} tokens
// and finally {type:"end"}. Message shapes follow twilio.com/docs/voice/conversationrelay/websocket-messages.
import { CallbackDialog, ClinicDialog, PatientDialog, type Extractor, type Turn } from "../voice/dialogs.js";
import type { Campaign } from "./campaign.js";
import { speakName } from "../voice/words.js";

export interface RelayIn {
  type: string;
  callSid?: string;
  customParameters?: Record<string, string>;
  voicePrompt?: string;
  last?: boolean;
  digit?: string;
  description?: string;
  utteranceUntilInterrupt?: string;
}

export type RelayOut =
  | { type: "text"; token: string; last: boolean; interruptible?: boolean }
  | { type: "end"; handoffData?: string };

export class RelaySession {
  private dialog: PatientDialog | ClinicDialog | CallbackDialog | null = null;
  private who = "";
  private ended = false;
  /** Prompts are handled one at a time, in order. */
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly campaign: Campaign,
    private readonly send: (m: RelayOut) => void,
    private readonly extractor: Extractor = {},
  ) {}

  /** The greeting is spoken by Twilio from the TwiML welcomeGreeting, so the dialog must be built the same way. */
  static greetingFor(campaign: Campaign, kind: string, id: string): string {
    return RelaySession.makeDialog(campaign, kind, id).greeting();
  }

  private static makeDialog(campaign: Campaign, kind: string, id: string, extractor: Extractor = {}): PatientDialog | ClinicDialog | CallbackDialog {
    if (kind === "patient") {
      const p = campaign.ctx.byId.get(id);
      if (!p) throw new Error(`unknown patient ${id}`);
      const home = campaign.clinic(p.homeClinic);
      return new PatientDialog({ firstName: campaign.firstName(p), clinicName: speakName(home.name) }, campaign.patientBackend(id), extractor);
    }
    if (kind === "callback") {
      const p = campaign.ctx.byId.get(id);
      const offer = campaign.offerFor(id);
      if (!p || !offer) throw new Error(`no held chair for ${id}`);
      return new CallbackDialog({ firstName: campaign.firstName(p) }, offer, campaign.patientBackend(id));
    }
    if (kind === "clinic") {
      campaign.clinic(id);
      return new ClinicDialog({ networkName: "the kidney care network", closedCount: campaign.world.closed.length }, campaign.clinicBackend(id), extractor);
    }
    throw new Error(`unknown call kind ${kind}`);
  }

  handle(raw: string): Promise<void> {
    this.chain = this.chain.then(() => this.handleOne(raw)).catch((e) => {
      this.campaign.emitEvent("note", this.who || "relay", `error: ${(e as Error).message}`);
      this.speak({ say: ["Sorry, something went wrong on our side. A person from the kidney network will call you back."], end: { reason: "server error" } });
    });
    return this.chain;
  }

  private async handleOne(raw: string): Promise<void> {
    let m: RelayIn;
    try {
      m = JSON.parse(raw) as RelayIn;
    } catch {
      return; // ignore malformed input; Twilio only sends JSON
    }
    if (this.ended) return;
    switch (m.type) {
      case "setup": {
        const kind = m.customParameters?.kind ?? "";
        const id = m.customParameters?.id ?? "";
        this.who = id;
        this.dialog = RelaySession.makeDialog(this.campaign, kind, id, this.extractor);
        if (kind === "patient" || kind === "callback") this.campaign.setPatient(id, "calling");
        else this.campaign.setClinic(id, "calling");
        this.campaign.emitEvent("say", id, this.dialog.greeting());
        return;
      }
      case "prompt": {
        if (!this.dialog || m.last === false) return; // wait for the full sentence
        const text = m.voicePrompt ?? "";
        this.campaign.emitEvent("hear", this.who, text);
        this.speak(await this.dialog.onPrompt(text));
        return;
      }
      case "dtmf": {
        if (!this.dialog || !m.digit) return;
        this.campaign.emitEvent("hear", this.who, `[pressed ${m.digit}]`);
        this.speak(await this.dialog.onDtmf(m.digit));
        return;
      }
      case "interrupt":
        this.campaign.emitEvent("note", this.who, `caller spoke over the agent after: "${m.utteranceUntilInterrupt ?? ""}"`);
        return;
      case "error":
        this.campaign.emitEvent("note", this.who, `twilio error: ${m.description ?? ""}`);
        return;
      default:
        return;
    }
  }

  private speak(t: Turn) {
    for (const line of t.say) {
      this.campaign.emitEvent("say", this.who, line);
      this.send({ type: "text", token: line, last: true });
    }
    if (t.end) {
      this.ended = true;
      this.send({ type: "end", handoffData: JSON.stringify({ reason: t.end.reason, who: this.who, ...(t.end.handoff ?? {}) }) });
    }
  }

  /** Call ended without the dialog finishing (hang up, dropped line). */
  closed() {
    if (this.ended || !this.dialog) return;
    this.ended = true;
    if (this.dialog instanceof PatientDialog) {
      const r = this.dialog.result;
      if (!r.accepted && !r.held && !r.danger) this.campaign.setPatient(this.who, r.reached ? "handed off" : "unreached", "call ended early");
    } else if (this.dialog instanceof CallbackDialog) {
      if (!this.dialog.accepted) this.campaign.setPatient(this.who, "offered", "call back not finished");
    } else if (this.campaign.clinicStatus.get(this.who) === "calling") this.campaign.setClinic(this.who, "waiting", "call ended early");
  }
}
