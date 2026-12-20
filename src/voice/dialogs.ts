// The two call scripts as fixed state machines. The model (if any) only helps understand speech;
// these rules decide what is asked, what is read back, and what happens next.
import type { Ride, Slot } from "../types.js";
import { detectDanger, parseNumbers, parseRide, parseShiftCounts, parseYesNo, parseZip, saysHome, saysWrongPerson } from "./nlu.js";
import { shiftPhrase, slotPhrase } from "./words.js";

export interface Turn {
  say: string[];
  /** End the call. handoff tells Twilio where to go next (a nurse, 911 advice, a person). */
  end?: { reason: string; handoff?: Record<string, string> };
}

/** Optional language model helper: turns a free answer into a field. Must return null when unsure. */
export interface Extractor {
  ride?(text: string): Promise<Ride | null> | Ride | null;
  shiftCounts?(text: string): Promise<Partial<Record<number, number>>> | Partial<Record<number, number>>;
}

// ------------------------------------------------------------------ patient call
export interface ChairOffer {
  ccn: string;
  clinicName: string;
  city: string;
  slot: Slot;
  rideBooked: boolean;
}

export interface PatientBackend {
  now(): number;
  weekday0: number;
  /** Find a chair now with what we know. "hold" means not urgent yet: we will call back. */
  /** "hold": not due yet, call back later. "wait": due, but no confirmed chair yet; call back within the hour. */
  findChair(info: { located: { lat: number; lon: number } | "home"; ride: Ride }): ChairOffer | "hold" | "wait" | null;
  accept(offer: ChairOffer): void;
  decline(offer: ChairOffer): void;
  locateZip(zip: string): { lat: number; lon: number } | null;
  escalate(reason: string): void;
}

export type PatientState = "identity" | "safety" | "location" | "location_zip" | "ride" | "offer" | "done";

export interface PatientResult {
  reached: boolean;
  danger: string | null;
  location: "home" | { zip: string } | null;
  ride: Ride | null;
  offer: ChairOffer | null;
  accepted: boolean;
  held: boolean;
  escalated: string | null;
}

const DIET = "Until then, keep to your emergency kidney diet: small amounts of fluid, low salt, and low potassium.";

export class PatientDialog {
  state: PatientState = "identity";
  result: PatientResult = { reached: false, danger: null, location: null, ride: null, offer: null, accepted: false, held: false, escalated: null };
  private misses = 0;
  private declined = 0;
  private dtmfMode = false;

  constructor(
    private p: { firstName: string; clinicName: string },
    private backend: PatientBackend,
    private extractor: Extractor = {},
  ) {}

  greeting(): string {
    return `Hello, this is the kidney care line calling for patients of ${this.p.clinicName}. Your clinic is closed after the storm, and I am calling to get you a dialysis chair. Am I speaking with ${this.p.firstName}?`;
  }

  async onDtmf(digit: string): Promise<Turn> {
    const map: Record<string, string> = { "1": "yes", "2": "no" };
    if (this.state === "ride") {
      const rides: Record<string, string> = { "1": "I can drive", "2": "family drives me", "3": "paratransit", "4": "no ride" };
      return this.onPrompt(rides[digit] ?? "");
    }
    if (this.state === "location") return this.onPrompt(digit === "1" ? "home" : digit === "2" ? "somewhere else" : "");
    if (this.state === "location_zip") return this.onPrompt(digit);
    return this.onPrompt(map[digit] ?? "");
  }

  async onPrompt(text: string): Promise<Turn> {
    // Safety comes first in every state, every time.
    const danger = detectDanger(text);
    if (danger && this.state !== "done") {
      this.result.danger = danger;
      this.state = "done";
      this.backend.escalate(`danger: ${danger}`);
      return {
        say: ["That sounds serious. Please hang up and call 9 1 1 now. I am also telling your care team right away."],
        end: { reason: "danger", handoff: { reason: "danger", detail: danger } },
      };
    }
    switch (this.state) {
      case "identity": {
        if (saysWrongPerson(text)) {
          this.state = "done";
          this.backend.escalate("reached someone else");
          return {
            say: [`Thank you. Please ask ${this.p.firstName} to call this number back as soon as they can. Their dialysis clinic is closed and we are finding them a chair.`],
            end: { reason: "wrong person" },
          };
        }
        const yn = parseYesNo(text);
        if (yn === "yes") {
          this.result.reached = true;
          this.state = "safety";
          return { say: ["Thank you. First, a safety question. Right now, do you have chest pain, trouble breathing, or feel confused?"] };
        }
        if (yn === "no") {
          this.state = "done";
          this.backend.escalate("not the patient");
          return { say: [`Okay. Please ask ${this.p.firstName} to call this number back today. Their clinic is closed and we have a chair to find for them. Goodbye.`], end: { reason: "not the patient" } };
        }
        return this.miss(`Sorry, I did not catch that. Am I speaking with ${this.p.firstName}? You can say yes or no, or press 1 for yes.`);
      }
      case "safety": {
        const yn = parseYesNo(text);
        if (yn === "yes") {
          this.result.danger = "said yes to the safety question";
          this.state = "done";
          this.backend.escalate("danger: yes to safety question");
          return { say: ["Please hang up and call 9 1 1 now. I am telling your care team right away."], end: { reason: "danger", handoff: { reason: "danger" } } };
        }
        if (yn === "no") {
          this.state = "location";
          this.misses = 0;
          return { say: ["Good. Are you at home right now, or did you go somewhere else because of the storm? Press 1 for home, 2 for somewhere else."] };
        }
        return this.miss("Sorry. Do you have chest pain, trouble breathing, or feel confused right now? Please say yes or no.");
      }
      case "location": {
        if (saysHome(text)) {
          this.result.location = "home";
          return this.toRide();
        }
        const zip = parseZip(text);
        if (zip) return this.takeZip(zip);
        this.state = "location_zip";
        this.misses = 0;
        return { say: ["Okay. What is the ZIP code where you are staying now? You can say it or type it on the keypad."] };
      }
      case "location_zip": {
        const zip = parseZip(text);
        if (zip) return this.takeZip(zip);
        if (saysHome(text)) {
          this.result.location = "home";
          return this.toRide();
        }
        return this.miss("Sorry, I need the five digit ZIP code where you are now. You can type it on the keypad.");
      }
      case "ride": {
        let ride = parseRide(text);
        if (!ride && this.extractor.ride) ride = await this.extractor.ride(text);
        if (!ride) return this.miss("Sorry. Can you drive, does family drive you, do you use a van service, or do you have no ride? Press 1 drive, 2 family, 3 van service, 4 no ride.");
        this.result.ride = ride;
        return this.offerChair();
      }
      case "offer": {
        const yn = parseYesNo(text);
        const offer = this.result.offer!;
        if (yn === "yes") {
          this.backend.accept(offer);
          this.result.accepted = true;
          this.state = "done";
          const ride = offer.rideBooked ? " A ride is booked for you; the driver will call before pickup." : "";
          return {
            say: [`Your chair is confirmed at ${offer.clinicName} in ${offer.city}, ${slotPhrase(offer.slot, this.backend.now(), this.backend.weekday0)}.${ride} Please bring your medicine list. ${DIET} Goodbye, and take care.`],
            end: { reason: "chair confirmed" },
          };
        }
        if (yn === "no") {
          this.backend.decline(offer);
          this.declined++;
          if (this.declined >= 2) {
            this.state = "done";
            this.backend.escalate("declined two chairs");
            return { say: ["I understand. A person from the kidney network will call you back today to work it out with you. Goodbye."], end: { reason: "declined twice" } };
          }
          return this.offerChair("Okay, let me look for another chair.");
        }
        return this.miss(`Can you be at ${offer.clinicName}, ${slotPhrase(offer.slot, this.backend.now(), this.backend.weekday0)}? Please say yes or no, or press 1 for yes, 2 for no.`);
      }
      default:
        return { say: [] };
    }
  }

  private takeZip(zip: string): Turn {
    const pt = this.backend.locateZip(zip);
    if (!pt) return this.miss(`I did not find ZIP code ${zip.split("").join(" ")}. Can you say it again?`);
    this.result.location = { zip };
    return this.toRide(`Thank you, ZIP code ${zip.split("").join(" ")}.`);
  }

  private toRide(prefix = ""): Turn {
    this.state = "ride";
    this.misses = 0;
    return { say: [`${prefix} How will you get to dialysis? You can say: I can drive, family drives me, I use a van service, or I have no ride.`.trim()] };
  }

  private offerChair(prefix = ""): Turn {
    const loc = this.result.location;
    const located = loc === "home" || loc === null ? "home" : this.backend.locateZip(loc.zip)!;
    const offer = this.backend.findChair({ located, ride: this.result.ride! });
    if (offer === "wait") {
      this.result.held = true;
      this.state = "done";
      return { say: [`${prefix} Clinics near you are confirming their open chairs right now. I will call you back within the hour with your chair. If you feel worse before then, call 9 1 1. ${DIET} Goodbye.`.trim()], end: { reason: "waiting for chairs" } };
    }
    if (offer === "hold") {
      this.result.held = true;
      this.state = "done";
      return { say: [`${prefix} Your next treatment is not due yet, and more clinics are telling us their open chairs. I will call you back today with your chair. ${DIET} Goodbye.`.trim()], end: { reason: "held for call back" } };
    }
    if (!offer) {
      this.state = "done";
      this.backend.escalate("no chair found");
      return { say: [`${prefix} I could not find a chair you can reach yet. I am passing you to the kidney network now, and they will call you back within the hour. If you feel worse, call 9 1 1. Goodbye.`.trim()], end: { reason: "no chair", handoff: { reason: "no chair" } } };
    }
    this.result.offer = offer;
    this.state = "offer";
    this.misses = 0;
    const ride = offer.rideBooked ? " I can book a ride for you." : "";
    return { say: [`${prefix} I have a chair for you at ${offer.clinicName} in ${offer.city}, ${slotPhrase(offer.slot, this.backend.now(), this.backend.weekday0)}.${ride} Can you make that?`.trim()] };
  }

  private miss(reprompt: string): Turn {
    this.misses++;
    if (this.misses >= 3) {
      this.state = "done";
      this.result.escalated = "could not understand";
      this.backend.escalate("could not understand");
      return { say: ["I am sorry, I am having trouble hearing you. A person from the kidney network will call you back shortly. Goodbye."], end: { reason: "not understood", handoff: { reason: "not understood" } } };
    }
    this.dtmfMode = this.misses >= 2;
    return { say: [reprompt] };
  }
}

// ------------------------------------------------------------------ clinic call
export interface ClinicBackend {
  now(): number;
  weekday0: number;
  days: number[]; // which days to ask about, e.g. [1, 2] for tomorrow and the day after
  /** Store what the clinic confirmed: extra chairs per asked day and shift. */
  confirm(extra: Record<number, number[]>): void;
  escalate(reason: string): void;
}

export type ClinicState = "open" | "day" | "late" | "readback" | "done";

export class ClinicDialog {
  state: ClinicState = "open";
  extra: Record<number, number[]> = {};
  private dayIdx = 0;
  private misses = 0;

  constructor(private c: { networkName: string; closedCount: number }, private backend: ClinicBackend, private extractor: Extractor = {}) {}

  greeting(): string {
    return `Hello, this is the kidney care line working with ${this.c.networkName}. ${this.c.closedCount} dialysis clinics nearby are closed after the storm. Is your clinic open, and can you take extra patients?`;
  }

  private dayWord(d: number): string {
    return slotPhrase({ day: d, shift: 0 }, this.backend.now(), this.backend.weekday0).replace(/ at .*/, "");
  }

  async onPrompt(text: string): Promise<Turn> {
    switch (this.state) {
      case "open": {
        const yn = parseYesNo(text);
        if (yn === "no") {
          this.state = "done";
          this.backend.confirm({});
          return { say: ["Understood, thank you. We will not send anyone to you. Goodbye."], end: { reason: "clinic cannot help" } };
        }
        if (yn === "yes" || parseNumbers(text).length > 0) {
          this.state = "day";
          return { say: [this.askDay()] };
        }
        return this.miss("Sorry. Is your clinic open and able to take extra patients? Yes or no?");
      }
      case "day": {
        let counts = parseShiftCounts(text);
        if (Object.keys(counts).length === 0 && this.extractor.shiftCounts) counts = await this.extractor.shiftCounts(text);
        const nums = parseNumbers(text);
        if (Object.keys(counts).length === 0 && nums.length === 1 && nums[0] === 0) counts = { 0: 0, 1: 0, 2: 0 };
        if (Object.keys(counts).length === 0) return this.miss(`Sorry. For ${this.dayWord(this.backend.days[this.dayIdx]!)}, how many extra patients on the morning, midday and afternoon shifts? For example: four, two and six.`);
        const d = this.backend.days[this.dayIdx]!;
        this.extra[d] = [counts[0] ?? 0, counts[1] ?? 0, counts[2] ?? 0, 0];
        this.misses = 0;
        this.state = "late";
        return { say: [`Can you add a late shift at 9 at night ${this.dayWord(d)}? If yes, how many chairs? Say none if not.`] };
      }
      case "late": {
        const d = this.backend.days[this.dayIdx]!;
        const yn = parseYesNo(text);
        const nums = parseNumbers(text);
        if (nums.length > 0) this.extra[d]![3] = nums[0]!;
        else if (yn === "no" || /none|nothing/.test(text.toLowerCase())) this.extra[d]![3] = 0;
        else return this.miss("How many chairs on a late shift at 9 at night? Say none if you cannot add one.");
        this.misses = 0;
        this.dayIdx++;
        if (this.dayIdx < this.backend.days.length) {
          this.state = "day";
          return { say: [this.askDay()] };
        }
        this.state = "readback";
        return { say: [this.readback()] };
      }
      case "readback": {
        const yn = parseYesNo(text);
        if (yn === "yes") {
          this.backend.confirm(this.extra);
          this.state = "done";
          return { say: ["Thank you. These chairs are now held for displaced patients only. We will call or text you each patient's name before they arrive. Goodbye."], end: { reason: "capacity confirmed" } };
        }
        if (yn === "no") {
          this.dayIdx = 0;
          this.extra = {};
          this.state = "day";
          return { say: [`Sorry about that. Let's go again. ${this.askDay()}`] };
        }
        return this.miss(`${this.readback()}`);
      }
      default:
        return { say: [] };
    }
  }

  async onDtmf(digit: string): Promise<Turn> {
    if (this.state === "open" || this.state === "readback") return this.onPrompt(digit === "1" ? "yes" : digit === "2" ? "no" : "");
    return this.onPrompt(digit);
  }

  private askDay(): string {
    const d = this.backend.days[this.dayIdx]!;
    return `For ${this.dayWord(d)}, how many extra patients can you take on your morning, midday and afternoon shifts?`;
  }

  readback(): string {
    const parts = this.backend.days.map((d) => {
      const row = this.extra[d] ?? [0, 0, 0, 0];
      const bits = row.map((n, s) => (n > 0 ? `${n} at ${shiftPhrase(s)}` : null)).filter(Boolean);
      return `${this.dayWord(d)}: ${bits.length ? bits.join(", ") : "none"}`;
    });
    return `Let me read that back. ${parts.join(". ")}. Is that right?`;
  }

  private miss(reprompt: string): Turn {
    this.misses++;
    if (this.misses >= 3) {
      this.state = "done";
      this.backend.escalate("clinic answers unclear");
      return { say: ["Sorry, I am having trouble. A person from the kidney network will call you back. Thank you."], end: { reason: "not understood" } };
    }
    return { say: [reprompt] };
  }
}

// ------------------------------------------------------------------ call back with a held chair
export class CallbackDialog {
  done = false;
  accepted = false;
  private misses = 0;

  constructor(private p: { firstName: string }, private offer: ChairOffer, private backend: PatientBackend) {}

  greeting(): string {
    const ride = this.offer.rideBooked ? " A ride is booked for you." : "";
    return `Hello ${this.p.firstName}, this is the kidney care line calling back with your dialysis chair: ${this.offer.clinicName} in ${this.offer.city}, ${slotPhrase(this.offer.slot, this.backend.now(), this.backend.weekday0)}.${ride} Can you make that?`;
  }

  async onDtmf(digit: string): Promise<Turn> {
    return this.onPrompt(digit === "1" ? "yes" : digit === "2" ? "no" : "");
  }

  async onPrompt(text: string): Promise<Turn> {
    if (this.done) return { say: [] };
    const danger = detectDanger(text);
    if (danger) {
      this.done = true;
      this.backend.escalate(`danger: ${danger}`);
      return { say: ["That sounds serious. Please hang up and call 9 1 1 now. I am telling your care team right away."], end: { reason: "danger", handoff: { reason: "danger", detail: danger } } };
    }
    const yn = parseYesNo(text);
    if (yn === "yes") {
      this.done = true;
      this.accepted = true;
      this.backend.accept(this.offer);
      return { say: [`Great, it is confirmed. Please bring your medicine list. ${DIET} Goodbye.`], end: { reason: "chair confirmed" } };
    }
    if (yn === "no") {
      this.done = true;
      this.backend.decline(this.offer);
      this.backend.escalate("declined call back chair");
      return { say: ["Okay. A person from the kidney network will call you today to find one that works. Goodbye."], end: { reason: "declined", handoff: { reason: "declined" } } };
    }
    this.misses++;
    if (this.misses >= 3) {
      this.done = true;
      this.backend.escalate("could not understand");
      return { say: ["Sorry, I am having trouble hearing you. A person will call you back. Goodbye."], end: { reason: "not understood" } };
    }
    return { say: ["Can you make that time? Please say yes or no, or press 1 for yes, 2 for no."] };
  }
}
