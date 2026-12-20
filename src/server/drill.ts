// The drill robot plays every patient and clinic that has no real phone, through the exact same
// relay messages Twilio would send. Who answers, and what clinics can offer, come from the
// simulated world, so a drill is a live walk through one test scenario.
import type { Patient, Ride } from "../types.js";
import { triageOrder } from "../engine/policies.js";
import { roadKm } from "../sim/geo.js";
import { keyedUniform } from "../sim/rng.js";
import type { Campaign } from "./campaign.js";
import { RelaySession, type RelayOut } from "./relay.js";

export interface DrillOptions {
  lines: number;
  /** Campaign minutes per real minute. 60 means a 4 minute call takes 4 seconds. */
  speed: number;
  /** Ids played by real phones; the robot skips them. */
  skip?: Set<string>;
  maxAttempts?: number;
}

const RIDE_WORDS: Record<Ride, string> = { own_car: "I can drive myself", family: "my daughter drives me", paratransit: "I use the van service", none: "I have no ride" };
const NUM = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const say = (n: number) => (n <= 20 ? NUM[n]! : String(n));

type Job = { kind: "clinic" | "patient" | "callback"; id: string; attempt: number; notBefore: number };

export class Drill {
  private queue: Job[] = [];
  private stopped = false;
  private active = 0;
  readonly transcript: string[] = [];

  constructor(private readonly c: Campaign, private readonly o: DrillOptions) {
    c.on("callback", (pid: string) => {
      if (!o.skip?.has(pid)) this.queue.push({ kind: "callback", id: pid, attempt: 1, notBefore: 0 });
    });
  }

  stop() {
    this.stopped = true;
  }

  private sleep(campaignMinutes: number) {
    return new Promise((r) => setTimeout(r, (campaignMinutes * 60000) / this.o.speed));
  }

  async run(): Promise<void> {
    this.c.setSpeed(this.o.speed);
    const skip = this.o.skip ?? new Set<string>();
    for (const cl of this.c.world.open) if (!skip.has(cl.ccn)) this.queue.push({ kind: "clinic", id: cl.ccn, attempt: 1, notBefore: 0 });
    for (const p of triageOrder(this.c.world)) if (!skip.has(p.id)) this.queue.push({ kind: "patient", id: p.id, attempt: 1, notBefore: 0 });
    const workers = Array.from({ length: this.o.lines }, (_, i) => this.worker(i));
    const replanner = this.replanLoop();
    await Promise.all(workers);
    this.stopped = true;
    await replanner;
  }

  private async replanLoop() {
    while (!this.stopped) {
      await this.sleep(15);
      if (!this.stopped) this.c.replanHeld();
    }
  }

  private async worker(i: number) {
    await this.sleep(i / 60); // one call per second
    while (!this.stopped) {
      const now = this.c.now();
      const idx = this.queue.findIndex((j) => j.notBefore <= now);
      if (idx < 0) {
        if (this.queue.length === 0 && this.active === 0) {
          // Everyone has been called. As in the simulation: stop holding, place who can be placed, hand off the rest.
          this.c.ctx.allResolved = true;
          this.c.replanHeld();
          if (this.queue.length > 0) continue;
          for (const [id, st] of this.c.patientStatus) if (st === "held") this.c.setPatient(id, "handed off", "no chair found by end of calls");
          return;
        }
        if (now >= this.c.world.days * 1440) return;
        await this.sleep(1);
        continue;
      }
      const job = this.queue.splice(idx, 1)[0]!;
      this.active++;
      try {
        await this.call(job);
      } finally {
        this.active--;
      }
    }
  }

  private answered(job: Job): boolean {
    const w = this.c.world;
    if (job.kind === "clinic") return keyedUniform(w.seed, `clinic|${job.id}|${job.attempt}`) < w.truth.get(job.id)!.answerProb;
    const p = this.c.ctx.byId.get(job.id)!;
    return keyedUniform(w.seed, `${job.kind}|${job.id}|${job.attempt}`) < p.answerProb;
  }

  private async call(job: Job) {
    const max = job.kind === "clinic" ? 5 : this.o.maxAttempts ?? 3;
    if (!this.answered(job)) {
      await this.sleep(0.75);
      if (job.attempt < max) this.queue.push({ ...job, attempt: job.attempt + 1, notBefore: this.c.now() + 30 });
      else if (job.kind === "patient") this.c.setPatient(job.id, "unreached", `no answer after ${max} tries`);
      else if (job.kind === "callback") this.c.setPatient(job.id, "offered", "call back unanswered; voicemail left");
      return;
    }
    const lines = job.kind === "clinic" ? this.clinicLines(job.id) : job.kind === "patient" ? this.patientLines(this.c.ctx.byId.get(job.id)!) : ["yes, I can make it"];
    let ended = false;
    const s = new RelaySession(this.c, (m: RelayOut) => {
      if (m.type === "end") ended = true;
      else this.transcript.push(`${job.id} agent: ${m.token}`);
    });
    this.transcript.push(`${job.id} [${job.kind === "callback" ? "call back" : `${job.kind} call`}]`);
    this.transcript.push(`${job.id} agent: ${RelaySession.greetingFor(this.c, job.kind, job.id)}`);
    await s.handle(JSON.stringify({ type: "setup", callSid: `DRILL-${job.kind}-${job.id}-${job.attempt}`, customParameters: { kind: job.kind, id: job.id } }));
    for (const l of lines) {
      if (ended) break;
      await this.sleep(0.6);
      this.transcript.push(`${job.id} caller: ${l}`);
      await s.handle(JSON.stringify({ type: "prompt", voicePrompt: l, last: true, lang: "en-US" }));
    }
    if (!ended) s.closed();
  }

  /** What a clinic's charge nurse says, from the clinic's true spare chairs. */
  clinicLines(ccn: string): string[] {
    const t = this.c.world.truth.get(ccn)!;
    const days = this.c.askDays();
    const any = days.some((d) => (t.extra[d] ?? []).some((n) => n > 0));
    if (!any) return ["no, sorry, we are full"];
    const out = ["yes, we are open"];
    for (const d of days) {
      const r = t.extra[d] ?? [0, 0, 0, 0];
      out.push(`${say(r[0]!)}, ${say(r[1]!)} and ${say(r[2]!)}`);
      out.push(r[3]! > 0 ? `yes, ${say(r[3]!)}` : "none");
    }
    out.push("yes, that's right");
    return out;
  }

  /** What a patient says: who they are, where they are now, how they travel, and yes to the chair. */
  patientLines(p: Patient): string[] {
    const out = ["yes, this is me", "no, I feel okay"];
    if (!p.evacuated) out.push("I'm at home");
    else {
      out.push("I went to my sister's place");
      out.push(this.zipNear(p).split("").join(" "));
    }
    out.push(RIDE_WORDS[p.ride], "yes", "yes");
    return out;
  }

  private zipNear(p: Patient): string {
    let best = { zip: "00000", d: Infinity };
    for (const c of [...this.c.world.open, ...this.c.world.closed]) {
      const d = roadKm(p.lat, p.lon, c.lat, c.lon);
      if (d < best.d) best = { zip: c.zip, d };
    }
    return best.zip;
  }
}
