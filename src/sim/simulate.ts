// Runs one arm on one world: the calls (who is reached when), the arm's decisions, then who is
// really treated, when and where. Call outcomes come from keyed draws, so every arm faces the same
// answered and unanswered calls.
import type { Assignment, Patient, Slot } from "../types.js";
import { ChairLedger } from "../engine/ledger.js";
import type { Arm, Ctx } from "../engine/policies.js";
import { roadKm } from "./geo.js";
import { keyedUniform } from "./rng.js";
import { maxTravel, type World } from "./scenario.js";
import { CALLS_START, DAY, SHIFT_COUNT, deadlineDay, nextUsualSlot, slotStart } from "./time.js";

export interface CallerModel {
  /** Staff: completed conversations per person per hour (assumption, swept). */
  staffPeople: number;
  staffCallsPerHour: number;
  /** Agent: live lines and the gap between call starts, in minutes (1 per second). */
  agentLines: number;
  agentPaceMin: number;
}

export const DEFAULT_CALLERS: CallerModel = { staffPeople: 3, staffCallsPerHour: 15, agentLines: 30, agentPaceMin: 1 / 60 };

const MAX_ATTEMPTS = 3;
const CLINIC_ATTEMPTS = 5;
const RETRY_WAIT = 30;

type TaskKind = "clinic" | "patient" | "contact" | "callback";
interface Task {
  kind: TaskKind;
  id: string;
  attempt: number;
  readyAt: number;
  prio: number;
}

export interface PatientOutcome {
  id: string;
  reachedAt: number | null;
  told: Assignment | null;
  treatedAt: number | null;
  treatedCcn: string | null;
  onTime: boolean;
  travelKm: number | null;
  selfDirected: boolean;
}

export interface RunResult {
  arm: string;
  world: string;
  patients: number;
  onTime: number;
  onTimeRate: number;
  /** Slots where more people came than the clinic had chairs (walk-ins included). */
  overCapacitySlots: number;
  /** Slots where patients booked by the arm, alone, were more than the clinic's real chairs. */
  overCapacityFromBookings: number;
  ledgerOver: number;
  unreached: number;
  reachAllMinute: number | null;
  callsPlaced: number;
  travelMedianKm: number | null;
  travelP90Km: number | null;
  ridesBooked: number;
  outcomes: PatientOutcome[];
}

export function simulate(world: World, arm: Arm, callers: CallerModel = DEFAULT_CALLERS): RunResult {
  const ledger = new ChairLedger();
  const byId = new Map(world.patients.map((p) => [p.id, p]));
  const ctx: Ctx = {
    world,
    ledger,
    now: CALLS_START,
    assignments: new Map(),
    pending: new Set(),
    allResolved: false,
    ridesUsed: [],
    byId,
  };
  const reachedAt = new Map<string, number>();
  const resolved = new Set<string>(); // reached or given up
  const told = new Map<string, Assignment>();
  let callsPlaced = 0;
  let reachAll: number | null = null;

  const tasks: Task[] = [];
  if (arm.callsClinics) world.open.forEach((c, i) => tasks.push({ kind: "clinic", id: c.ccn, attempt: 1, readyAt: CALLS_START, prio: i }));
  arm.orderPatients(world).forEach((p, i) => tasks.push({ kind: "patient", id: p.id, attempt: 1, readyAt: CALLS_START, prio: 10_000 + i }));

  const lineCount = arm.caller === "staff" ? callers.staffPeople : callers.agentLines;
  const lines = new Array<number>(lineCount).fill(CALLS_START);
  let lastStart = -Infinity;
  let nextReplan = CALLS_START + arm.replanEvery;
  const horizon = world.days * DAY;

  const dur = (kind: TaskKind, answered: boolean): number => {
    if (!answered) return arm.caller === "staff" ? 1.5 : 0.75;
    if (arm.caller === "staff") {
      const full = 60 / callers.staffCallsPerHour;
      return kind === "callback" ? full / 2 : full;
    }
    return kind === "clinic" ? 3 : kind === "callback" ? 2 : 4;
  };

  const markResolved = (id: string, t: number) => {
    resolved.add(id);
    if (resolved.size === world.patients.length && reachAll === null) {
      reachAll = t;
      ctx.allResolved = true;
    }
  };

  const doReplan = (t: number) => {
    ctx.now = t;
    for (const a of arm.replan(ctx)) {
      ctx.pending.delete(a.patientId);
      ctx.assignments.set(a.patientId, a);
      tasks.push({ kind: "callback", id: a.patientId, attempt: 1, readyAt: t, prio: 5_000 });
    }
  };

  let guard = 0;
  for (;;) {
    if (++guard > 2_000_000) throw new Error("simulation did not finish");
    if (tasks.length === 0) {
      // Calls are done; keep placing held patients while there is anything left to place.
      if (!Number.isFinite(arm.replanEvery) || ctx.pending.size === 0) break;
      const t = Math.max(Math.min(...lines), nextReplan);
      if (t >= horizon) break;
      ctx.allResolved = true;
      doReplan(t);
      nextReplan = t + arm.replanEvery;
      if (tasks.length === 0) break; // nothing more can be placed
      continue;
    }
    // Earliest free line.
    let li = 0;
    for (let i = 1; i < lines.length; i++) if (lines[i]! < lines[li]!) li = i;
    let t = lines[li]!;
    if (arm.caller === "agent") t = Math.max(t, lastStart + callers.agentPaceMin);
    if (t >= horizon) break;
    if (t >= nextReplan) {
      doReplan(t);
      nextReplan = t + arm.replanEvery;
    }
    // Best ready task.
    let bi = -1;
    for (let i = 0; i < tasks.length; i++) {
      const k = tasks[i]!;
      if (k.readyAt > t) continue;
      if (bi < 0 || k.prio < tasks[bi]!.prio || (k.prio === tasks[bi]!.prio && k.readyAt < tasks[bi]!.readyAt)) bi = i;
    }
    if (bi < 0) {
      let m = Infinity;
      for (const k of tasks) m = Math.min(m, k.readyAt);
      if (Number.isFinite(arm.replanEvery)) m = Math.min(m, Math.max(nextReplan, t + 1));
      lines[li] = Math.max(t + 1e-6, m);
      continue;
    }
    const task = tasks.splice(bi, 1)[0]!;
    if (arm.caller === "agent") lastStart = t;
    callsPlaced++;
    const draw = keyedUniform(world.seed, `${task.kind}|${task.id}|${task.attempt}`);

    if (task.kind === "clinic") {
      const truth = world.truth.get(task.id)!;
      const answered = draw < truth.answerProb;
      const end = t + dur("clinic", answered);
      lines[li] = end;
      if (answered) ledger.confirm(task.id, truth.extra, end);
      else if (task.attempt < CLINIC_ATTEMPTS) tasks.push({ ...task, attempt: task.attempt + 1, readyAt: end + RETRY_WAIT });
      continue;
    }

    const p = byId.get(task.id)!;
    if (task.kind === "patient" || task.kind === "contact") {
      const prob = task.kind === "patient" ? p.answerProb : p.contactProb;
      const answered = draw < prob;
      const end = t + dur(task.kind, answered);
      lines[li] = end;
      if (answered) {
        reachedAt.set(p.id, end);
        markResolved(p.id, end);
        ctx.now = end;
        const a = arm.onReached(ctx, p);
        if (a) {
          ctx.assignments.set(p.id, a);
          told.set(p.id, { ...a, toldAt: end });
        } else ctx.pending.add(p.id);
      } else if (task.kind === "patient" && task.attempt < MAX_ATTEMPTS) {
        tasks.push({ ...task, attempt: task.attempt + 1, readyAt: end + RETRY_WAIT });
      } else if (task.kind === "patient" && p.contactProb > 0) {
        tasks.push({ kind: "contact", id: p.id, attempt: 1, readyAt: end, prio: task.prio });
      } else {
        markResolved(p.id, end);
      }
      continue;
    }

    // callback: tell a patient their chair
    const answered = draw < p.answerProb;
    const end = t + dur("callback", answered);
    lines[li] = end;
    const a = ctx.assignments.get(p.id)!;
    if (answered) told.set(p.id, { ...a, toldAt: end });
    else if (task.attempt < MAX_ATTEMPTS) tasks.push({ ...task, attempt: task.attempt + 1, readyAt: end + 20 });
    else {
      // Voicemail or text. ASSUMPTION: heard with 0.8 (cell) or 0.6 (landline answering machine).
      const heard = keyedUniform(world.seed, `voicemail|${p.id}`) < (p.phone === "cell" ? 0.8 : 0.6);
      if (heard) told.set(p.id, { ...a, toldAt: end });
    }
  }
  const { outcomes: res, overSlots, overBooked } = resolveTreatment(world, told, reachedAt);
  const audit = ledger.audit();
  const treated = res.filter((o) => o.travelKm !== null).map((o) => o.travelKm!).sort((a, b) => a - b);
  const q = (x: number) => (treated.length ? treated[Math.min(treated.length - 1, Math.floor(x * treated.length))]! : null);
  const onTime = res.filter((o) => o.onTime).length;
  return {
    arm: arm.name,
    world: world.id,
    patients: world.patients.length,
    onTime,
    onTimeRate: onTime / world.patients.length,
    overCapacitySlots: overSlots,
    overCapacityFromBookings: overBooked,
    ledgerOver: audit.over,
    unreached: world.patients.length - reachedAt.size,
    reachAllMinute: reachAll,
    callsPlaced,
    travelMedianKm: q(0.5),
    travelP90Km: q(0.9),
    ridesBooked: [...told.values()].filter((a) => a.rideBooked).length,
    outcomes: res,
  };
}

/**
 * Who is really treated. Each open clinic treats up to its true extra chairs per shift. Patients
 * with a told chair come first; people who just show up are served first come, first served; anyone
 * turned away waits for the next shift at that clinic, for at most two more shifts, then goes to the ER.
 */
function resolveTreatment(
  world: World,
  told: Map<string, Assignment>,
  reachedAt: Map<string, number>,
): { outcomes: PatientOutcome[]; overSlots: number; overBooked: number } {
  let overSlots = 0;
  let overBooked = 0;
  const out = new Map<string, PatientOutcome>();
  type Arrival = { p: Patient; reserved: boolean; waited: number };
  const arrivals = new Map<string, Arrival[]>(); // key ccn|day|shift
  const key = (ccn: string, s: Slot) => `${ccn}|${s.day}|${s.shift}`;
  const push = (ccn: string, s: Slot, a: Arrival) => {
    const k = key(ccn, s);
    if (!arrivals.has(k)) arrivals.set(k, []);
    arrivals.get(k)!.push(a);
  };
  const openById = new Map(world.open.map((c) => [c.ccn, c]));

  for (const p of world.patients) {
    const a = told.get(p.id);
    const base: PatientOutcome = { id: p.id, reachedAt: reachedAt.get(p.id) ?? null, told: a ?? null, treatedAt: null, treatedCcn: null, onTime: false, travelKm: null, selfDirected: false };
    out.set(p.id, base);
    if (a) {
      const c = openById.get(a.ccn)!;
      const d = roadKm(p.lat, p.lon, c.lat, c.lon);
      if (d > maxTravel(p) && !a.rideBooked) continue; // cannot get there
      if (slotStart(a.slot) < a.toldAt) continue; // told too late
      push(a.ccn, a.slot, { p, reserved: true, waited: 0 });
      continue;
    }
    // Not told anything: some find care alone on their usual day at the nearest open clinic they can reach.
    if (keyedUniform(world.seed, `self|${p.id}`) >= p.selfDirectProb) continue;
    let best: { ccn: string; d: number } | null = null;
    for (const c of world.open) {
      const d = roadKm(p.lat, p.lon, c.lat, c.lon);
      if (d <= maxTravel(p) && (!best || d < best.d)) best = { ccn: c.ccn, d };
    }
    if (!best) continue;
    const s = nextUsualSlot(p.schedule, p.shift, world.weekday0, CALLS_START);
    base.selfDirected = true;
    push(best.ccn, s, { p, reserved: false, waited: 0 });
  }

  for (let d = 0; d < world.days; d++)
    for (let s = 0; s < SHIFT_COUNT; s++)
      for (const c of world.open) {
        const k = key(c.ccn, { day: d, shift: s });
        const list = arrivals.get(k);
        if (!list || list.length === 0) continue;
        const cap = world.truth.get(c.ccn)!.extra[d]?.[s] ?? 0;
        if (list.length > cap) overSlots++;
        if (list.filter((a) => a.reserved && a.waited === 0).length > cap) overBooked++;
        list.sort((a, b) => Number(b.waited > 0) - Number(a.waited > 0) || Number(b.reserved) - Number(a.reserved));
        list.forEach((a, i) => {
          if (i < cap) {
            const o = out.get(a.p.id)!;
            o.treatedAt = slotStart({ day: d, shift: s });
            o.treatedCcn = c.ccn;
            o.onTime = d <= deadlineDay(a.p.lastTreatmentDay);
            o.travelKm = roadKm(a.p.lat, a.p.lon, c.lat, c.lon);
          } else if (a.waited < 2) {
            const ns = s + 1 < SHIFT_COUNT ? { day: d, shift: s + 1 } : { day: d + 1, shift: 0 };
            if (ns.day < world.days) push(c.ccn, ns, { ...a, waited: a.waited + 1 });
          }
        });
      }
  return { outcomes: world.patients.map((p) => out.get(p.id)!), overSlots, overBooked };
}
