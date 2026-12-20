// A live campaign: one disaster world, one chair ledger, and the same matcher the test measured.
// Phone calls (real through Twilio, or typed through the text stand-in) feed it facts; it answers
// with confirmed chairs. Every change is pushed to listeners (the live board).
import { EventEmitter } from "node:events";
import type { Assignment, Clinic, Patient, Ride } from "../types.js";
import { ChairLedger } from "../engine/ledger.js";
import { DEFAULT_OURS, oursArm, type Ctx, type OursOptions } from "../engine/policies.js";
import type { World } from "../sim/scenario.js";
import { CALLS_START, DAY, SHIFT_COUNT, deadlineDay } from "../sim/time.js";
import type { ChairOffer, ClinicBackend, PatientBackend } from "../voice/dialogs.js";
import { speakName } from "../voice/words.js";

export type PatientStatus = "waiting" | "calling" | "held" | "offered" | "placed" | "danger" | "handed off" | "unreached";
export type ClinicStatus = "waiting" | "calling" | "confirmed" | "cannot help" | "handed off";

export interface BoardEvent {
  at: number;
  kind: "patient" | "clinic" | "say" | "hear" | "note";
  id: string;
  text: string;
}

const FIRST = ["Donna", "James", "Maria", "Robert", "Linda", "Michael", "Patricia", "David", "Barbara", "Joseph", "Elizabeth", "Charles", "Gloria", "Thomas", "Rosa", "Daniel", "Carol", "Anthony", "Ruth", "Willie"];

export class Campaign extends EventEmitter {
  readonly ledger = new ChairLedger();
  readonly ctx: Ctx;
  readonly patientStatus = new Map<string, PatientStatus>();
  readonly clinicStatus = new Map<string, ClinicStatus>();
  readonly log: BoardEvent[] = [];
  private readonly clinics: Map<string, Clinic>;
  private readonly arm = oursArm();
  private startMs: number;

  constructor(
    readonly world: World,
    private opts: { speed?: number; startMinute?: number; clock?: () => number; ours?: OursOptions } = {},
  ) {
    super();
    this.startMs = (opts.clock ?? Date.now)();
    this.baseMinute = opts.startMinute ?? CALLS_START;
    this.clinics = new Map([...world.open, ...world.closed].map((c) => [c.ccn, c]));
    this.ctx = { world, ledger: this.ledger, now: this.now(), assignments: new Map(), pending: new Set(), allResolved: false, ridesUsed: [], byId: new Map(world.patients.map((p) => [p.id, p])), refused: new Map() };
    for (const p of world.patients) this.patientStatus.set(p.id, "waiting");
    for (const c of world.open) this.clinicStatus.set(c.ccn, "waiting");
  }

  private baseMinute: number;

  /**
   * Judge dial-in line: the next role to hand a caller. A patient who is due and not yet called,
   * or an open clinic not yet called. Marks it "calling" so the next caller gets a new one.
   */
  nextDemo(kind: "patient" | "clinic"): string | null {
    if (kind === "clinic") {
      const c = this.world.open.find((k) => this.clinicStatus.get(k.ccn) === "waiting");
      if (!c) return null;
      this.setClinic(c.ccn, "calling", "judge dial-in");
      return c.ccn;
    }
    const waiting = this.world.patients.filter((p) => this.patientStatus.get(p.id) === "waiting");
    const p = waiting.find((x) => deadlineDay(x.lastTreatmentDay) <= 1) ?? waiting[0];
    if (!p) return null;
    this.setPatient(p.id, "calling", "judge dial-in");
    return p.id;
  }

  /**
   * Demo line only: let every open clinic but the first confirm two extra chairs per shift for the
   * next two days, as if their calls already happened, so a judge who dials in as a patient can be
   * offered a real chair. The first clinic is left for a judge who plays a charge nurse.
   */
  seedDemoChairs(): number {
    let n = 0;
    for (const k of this.world.open.slice(1)) {
      this.clinicBackend(k.ccn).confirm({ 1: [2, 2, 2, 0], 2: [2, 2, 2, 2] });
      n++;
    }
    return n;
  }

  /** Campaign minute: minutes since midnight of day 0. Real time, sped up for drills. */
  now(): number {
    const ms = (this.opts.clock ?? Date.now)() - this.startMs;
    return this.baseMinute + (ms / 60000) * (this.opts.speed ?? 1);
  }

  /** Change the clock speed from now on (a drill runs the clock fast). */
  setSpeed(speed: number) {
    const t = this.now();
    this.startMs = (this.opts.clock ?? Date.now)();
    this.baseMinute = t;
    this.opts.speed = speed;
  }

  firstName(p: Patient): string {
    const n = Number(p.id.replace(/\D/g, "")) || 0;
    return FIRST[n % FIRST.length]!;
  }

  clinic(ccn: string): Clinic {
    const c = this.clinics.get(ccn);
    if (!c) throw new Error(`unknown clinic ${ccn}`);
    return c;
  }

  emitEvent(kind: BoardEvent["kind"], id: string, text: string) {
    const e = { at: this.now(), kind, id, text };
    this.log.push(e);
    if (this.log.length > 2000) this.log.shift();
    this.emit("event", e);
  }

  setPatient(id: string, s: PatientStatus, note?: string) {
    this.patientStatus.set(id, s);
    this.emitEvent("patient", id, note ? `${s}: ${note}` : s);
  }

  setClinic(ccn: string, s: ClinicStatus, note?: string) {
    this.clinicStatus.set(ccn, s);
    this.emitEvent("clinic", ccn, note ? `${s}: ${note}` : s);
  }

  /** Days a clinic is asked about: tomorrow and the day after (today's shifts are mostly gone by the time anyone calls). */
  askDays(): number[] {
    const today = Math.floor(this.now() / DAY);
    return [today + 1, today + 2].filter((d) => d < this.world.days);
  }

  clinicBackend(ccn: string): ClinicBackend {
    return {
      now: () => this.now(),
      weekday0: this.world.weekday0,
      days: this.askDays(),
      confirm: (extra) => {
        const days = Object.keys(extra);
        const grid: number[][] = Array.from({ length: this.world.days }, () => new Array<number>(SHIFT_COUNT).fill(0));
        for (const d of days) grid[Number(d)] = [...extra[Number(d)]!];
        this.ledger.confirm(ccn, grid, this.now());
        const total = grid.flat().reduce((a, b) => a + b, 0);
        this.setClinic(ccn, total > 0 ? "confirmed" : "cannot help", `${total} extra chairs`);
        this.replanHeld();
      },
      escalate: (r) => this.setClinic(ccn, "handed off", r),
    };
  }

  patientBackend(pid: string): PatientBackend {
    const base = this.ctx.byId.get(pid);
    if (!base) throw new Error(`unknown patient ${pid}`);
    return {
      now: () => this.now(),
      weekday0: this.world.weekday0,
      locateZip: (zip) => this.locateZip(zip),
      findChair: ({ located, ride }) => this.findChair(base, located, ride),
      accept: (o) => {
        this.ctx.pending.delete(pid);
        this.setPatient(pid, "placed", `${speakName(o.clinicName)}, day ${o.slot.day} shift ${o.slot.shift}${o.rideBooked ? ", ride booked" : ""}`);
      },
      decline: (o) => {
        const a = this.ctx.assignments.get(pid);
        if (a && a.ccn === o.ccn) {
          this.ctx.assignments.delete(pid);
          this.ledger.release(a.ccn, a.slot, pid);
        }
        const set = this.ctx.refused!.get(pid) ?? new Set<string>();
        set.add(o.ccn);
        this.ctx.refused!.set(pid, set);
        this.emitEvent("note", pid, `declined ${speakName(o.clinicName)}`);
      },
      escalate: (r) => {
        this.setPatient(pid, r.startsWith("danger") ? "danger" : "handed off", r);
      },
    };
  }

  /** ZIP to a point: the mean location of CMS clinics in that ZIP, else in the same 3-digit area. */
  locateZip(zip: string): { lat: number; lon: number } | null {
    const all = [...this.clinics.values()];
    for (const match of [(c: Clinic) => c.zip === zip, (c: Clinic) => c.zip.slice(0, 3) === zip.slice(0, 3)]) {
      const hit = all.filter(match);
      if (hit.length) return { lat: hit.reduce((s, c) => s + c.lat, 0) / hit.length, lon: hit.reduce((s, c) => s + c.lon, 0) / hit.length };
    }
    return this.zipLookup?.(zip) ?? null;
  }

  /** Optional wider ZIP lookup (Census centroids), set by the server. */
  zipLookup?: (zip: string) => { lat: number; lon: number } | null;

  findChair(base: Patient, located: { lat: number; lon: number } | "home", ride: Ride): ChairOffer | "hold" | "wait" | null {
    // The call tells us where they are and how they travel; update what we know.
    const p: Patient = { ...base, ride, ...(located === "home" ? {} : { lat: located.lat, lon: located.lon, evacuated: true }) };
    this.ctx.byId.set(p.id, p);
    const i = this.world.patients.findIndex((x) => x.id === p.id);
    if (i >= 0) this.world.patients[i] = p;
    this.ctx.now = this.now();
    const prev = this.ctx.assignments.get(p.id);
    if (prev) {
      this.ledger.release(prev.ccn, prev.slot, p.id);
      this.ctx.assignments.delete(p.id);
    }
    const a = this.arm.onReached(this.ctx, p);
    if (!a) {
      // onReached returns null for "not urgent yet" or "nothing found". Tell them apart.
      const due = deadlineDay(p.lastTreatmentDay) < Math.floor(this.ctx.now / DAY) + (this.opts.ours ?? DEFAULT_OURS).holdDays;
      if (!due && this.ctx.now < (this.opts.ours ?? DEFAULT_OURS).holdUntil) {
        this.ctx.pending.add(p.id);
        this.setPatient(p.id, "held", "not due yet; will call back with a chair");
        return "hold";
      }
      if (this.ctx.allResolved) {
        this.setPatient(p.id, "handed off", "no reachable chair");
        return null;
      }
      // As in the simulation: keep them pending; the next replan places them when chairs are confirmed.
      this.ctx.pending.add(p.id);
      this.setPatient(p.id, "held", "due, waiting for a confirmed chair; will call back");
      return "wait";
    }
    this.ctx.assignments.set(p.id, a);
    const c = this.clinic(a.ccn);
    this.setPatient(p.id, "offered", `${speakName(c.name)}, day ${a.slot.day} shift ${a.slot.shift}`);
    return { ccn: a.ccn, clinicName: speakName(c.name), city: speakName(c.city), slot: a.slot, rideBooked: a.rideBooked };
  }

  /** The chair currently held for a patient, as it would be said on a call. */
  offerFor(pid: string): ChairOffer | null {
    const a = this.ctx.assignments.get(pid);
    if (!a) return null;
    const c = this.clinic(a.ccn);
    return { ccn: a.ccn, clinicName: speakName(c.name), city: speakName(c.city), slot: a.slot, rideBooked: a.rideBooked };
  }

  /** New chairs arrived: place held patients that are now due, as the simulation does every 15 minutes. */
  replanHeld(): Assignment[] {
    this.ctx.now = this.now();
    const out = this.arm.replan(this.ctx);
    for (const a of out) {
      this.ctx.pending.delete(a.patientId);
      this.ctx.assignments.set(a.patientId, a);
      this.setPatient(a.patientId, "offered", `call back: ${speakName(this.clinic(a.ccn).name)}, day ${a.slot.day} shift ${a.slot.shift}`);
      this.emit("callback", a.patientId);
    }
    return out;
  }

  summary() {
    const count = <T extends string>(m: Map<string, T>) => {
      const o: Record<string, number> = {};
      for (const v of m.values()) o[v] = (o[v] ?? 0) + 1;
      return o;
    };
    return {
      world: { id: this.world.id, event: this.world.event, closed: this.world.closed.length, open: this.world.open.length, patients: this.world.patients.length },
      now: this.now(),
      patients: count(this.patientStatus),
      clinics: count(this.clinicStatus),
      ledger: this.ledger.audit(),
    };
  }
}
