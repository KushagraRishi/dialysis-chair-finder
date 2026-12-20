// The five arms of the test plan (docs/test-plan.md, Amendment 1).
//   B1 staff + nearest open clinic        (today's default)
//   B2 staff + same company first
//   B3 staff + chatbot plan               (most overdue first, confirmed chairs only, nearest)
//   B4 agent + nearest open clinic        (isolates calling speed)
//   OURS agent + rules (min-cost flow over confirmed chairs, holds non-urgent patients, books rides)
import type { Assignment, Patient, Slot } from "../types.js";
import { ChairLedger } from "./ledger.js";
import { MinCostFlow } from "./mincostflow.js";
import { roadKm } from "../sim/geo.js";
import { maxTravel, type World } from "../sim/scenario.js";
import { DAY, NOTICE_MIN, deadlineDay, nextUsualSlot, slotStart } from "../sim/time.js";

/** What the arm knows and holds while calls run. */
export interface Ctx {
  world: World;
  ledger: ChairLedger;
  now: number;
  assignments: Map<string, Assignment>;
  pending: Set<string>;
  /** Everyone reached or given up on. */
  allResolved: boolean;
  ridesUsed: number[];
  byId: Map<string, Patient>;
  /** Live calls only: clinics a patient turned down. Never offered to them again. */
  refused?: Map<string, Set<string>>;
}

export interface Arm {
  name: string;
  caller: "staff" | "agent";
  callsClinics: boolean;
  replanEvery: number;
  orderPatients(w: World): Patient[];
  /** Decide during the reach call. Returning null leaves the patient pending. */
  onReached(ctx: Ctx, p: Patient): Assignment | null;
  /** Assign pending patients; each returned assignment needs a call back. */
  replan(ctx: Ctx): Assignment[];
}

export interface OursOptions {
  /** Hold a patient whose deadline is this many days or more after today, unless everyone is resolved. */
  holdDays: number;
  /** Never hold anyone past this minute. */
  holdUntil: number;
  /** Most edges kept per patient in the flow. */
  maxEdges: number;
}

export const DEFAULT_OURS: OursOptions = { holdDays: 2, holdUntil: 7 * 60 + DAY / 2, maxEdges: 40 };

export function distKm(p: Patient, ccn: string, w: World, cache: Map<string, number>): number {
  const k = `${p.id}|${ccn}`;
  let d = cache.get(k);
  if (d === undefined) {
    const c = w.open.find((x) => x.ccn === ccn)!;
    d = roadKm(p.lat, p.lon, c.lat, c.lon);
    cache.set(k, d);
  }
  return d;
}

function nearestOpen(ctx: Ctx, p: Patient, filter?: (ccn: string, chain: string) => boolean): string | null {
  let best: string | null = null;
  let bd = Infinity;
  for (const c of ctx.world.open) {
    if (filter && !filter(c.ccn, c.chain)) continue;
    const d = roadKm(p.lat, p.lon, c.lat, c.lon);
    if (d < bd) {
      bd = d;
      best = c.ccn;
    }
  }
  return best;
}

function usualSlot(ctx: Ctx, p: Patient): Slot {
  return nextUsualSlot(p.schedule, p.shift, ctx.world.weekday0, ctx.now + NOTICE_MIN);
}

function mk(ctx: Ctx, p: Patient, ccn: string, slot: Slot, rideBooked: boolean, reason: string): Assignment {
  return { patientId: p.id, ccn, slot, toldAt: ctx.now, rideBooked, reason };
}

// ---------- B1 and B4: nearest open clinic, usual day and shift, no capacity check ----------
function nearestArm(name: string, caller: "staff" | "agent"): Arm {
  return {
    name,
    caller,
    callsClinics: false,
    replanEvery: Infinity,
    orderPatients: (w) => [...w.patients],
    onReached(ctx, p) {
      const ccn = nearestOpen(ctx, p);
      if (!ccn) return null;
      return mk(ctx, p, ccn, usualSlot(ctx, p), false, "nearest open clinic, usual day");
    },
    replan: () => [],
  };
}

// ---------- B2: same company first ----------
const sameChainArm: Arm = {
  name: "B2 staff + same company first",
  caller: "staff",
  callsClinics: false,
  replanEvery: Infinity,
  orderPatients: (w) => [...w.patients],
  onReached(ctx, p) {
    const home = ctx.world.closed.find((c) => c.ccn === p.homeClinic)!;
    let ccn = nearestOpen(ctx, p, (x, chain) => {
      if (chain !== home.chain) return false;
      const c = ctx.world.open.find((o) => o.ccn === x)!;
      return roadKm(p.lat, p.lon, c.lat, c.lon) <= 80;
    });
    let reason = "same company, nearest";
    if (!ccn) {
      ccn = nearestOpen(ctx, p);
      reason = "no same-company clinic near; nearest open";
    }
    if (!ccn) return null;
    return mk(ctx, p, ccn, usualSlot(ctx, p), false, reason);
  },
  replan: () => [],
};

// ---------- B3: the chatbot plan ----------
export function triageOrder(w: World): Patient[] {
  return [...w.patients].sort((a, b) => {
    const da = deadlineDay(a.lastTreatmentDay) - deadlineDay(b.lastTreatmentDay);
    if (da !== 0) return da;
    const va = (a.phone === "landline" ? 1 : 0) + (a.ride === "none" ? 1 : 0);
    const vb = (b.phone === "landline" ? 1 : 0) + (b.ride === "none" ? 1 : 0);
    return vb - va || a.id.localeCompare(b.id);
  });
}

function chatbotPlace(ctx: Ctx, p: Patient): Assignment | null {
  const dl = deadlineDay(p.lastTreatmentDay);
  const from = ctx.now + NOTICE_MIN;
  const confirmed = ctx.world.open
    .filter((c) => ctx.ledger.isConfirmed(c.ccn, ctx.now))
    .map((c) => ({ c, d: roadKm(p.lat, p.lon, c.lat, c.lon) }))
    .sort((a, b) => a.d - b.d);
  // Nearest clinic in reach with an on-time chair.
  for (const { c, d } of confirmed) {
    if (d > maxTravel(p)) break;
    const s = ctx.ledger.openSlots(c.ccn, ctx.now, from, ctx.world.days).find((x) => x.day <= dl);
    if (s) return reserve(ctx, p, c.ccn, s, false, "chatbot plan: nearest confirmed chair");
  }
  // Out of reach: ask for a ride to the nearest on-time chair within 80 km.
  for (const { c, d } of confirmed) {
    if (d > 80) break;
    const s = ctx.ledger.openSlots(c.ccn, ctx.now, from, ctx.world.days).find((x) => x.day <= dl);
    if (s && rideFree(ctx, s.day)) return reserve(ctx, p, c.ccn, s, true, "chatbot plan: ride to nearest confirmed chair");
  }
  // Late chair in reach.
  for (const { c, d } of confirmed) {
    if (d > maxTravel(p)) break;
    const s = ctx.ledger.openSlots(c.ccn, ctx.now, from, ctx.world.days)[0];
    if (s) return reserve(ctx, p, c.ccn, s, false, "chatbot plan: late chair, nearest");
  }
  return null;
}

const chatbotArm: Arm = {
  name: "B3 staff + chatbot plan",
  caller: "staff",
  callsClinics: true,
  replanEvery: 30,
  orderPatients: triageOrder,
  onReached: chatbotPlace,
  replan(ctx) {
    const out: Assignment[] = [];
    for (const p of triageOrder(ctx.world)) {
      if (!ctx.pending.has(p.id)) continue;
      const a = chatbotPlace(ctx, p);
      if (a) out.push(a);
    }
    return out;
  },
};

// ---------- OURS: rules over confirmed chairs, solved together ----------
function rideFree(ctx: Ctx, day: number): boolean {
  return (ctx.ridesUsed[day] ?? 0) < ctx.world.ridesPerDay;
}

function reserve(ctx: Ctx, p: Patient, ccn: string, s: Slot, ride: boolean, reason: string): Assignment {
  ctx.ledger.reserve(ccn, s, p.id, ctx.now);
  if (ride) ctx.ridesUsed[s.day] = (ctx.ridesUsed[s.day] ?? 0) + 1;
  return mk(ctx, p, ccn, s, ride, reason);
}

/** Cost of giving patient p this chair. Lower is better. On-time always beats late. */
export function chairCost(distanceKm: number, slotDay: number, deadline: number): number {
  const late = Math.max(0, slotDay - deadline);
  return Math.round(distanceKm) + 1 + (late > 0 ? 5000 + 1000 * late : 0);
}

export function oursMatch(ctx: Ctx, patients: Patient[], opts: OursOptions): Assignment[] {
  if (patients.length === 0) return [];
  const w = ctx.world;
  const from = ctx.now + NOTICE_MIN;
  const cache = new Map<string, number>();
  const confirmed = w.open.filter((c) => ctx.ledger.isConfirmed(c.ccn, ctx.now));
  const slotIndex = new Map<string, { ccn: string; slot: Slot; cap: number }>();
  const edges: Array<{ pi: number; key: string; cost: number }> = [];
  patients.forEach((p, pi) => {
    const dl = deadlineDay(p.lastTreatmentDay);
    const mine: Array<{ key: string; cost: number }> = [];
    const no = ctx.refused?.get(p.id);
    for (const c of confirmed) {
      if (no?.has(c.ccn)) continue;
      const d = distKm(p, c.ccn, w, cache);
      if (d > maxTravel(p)) continue;
      for (const s of ctx.ledger.openSlots(c.ccn, ctx.now, from, w.days)) {
        if (s.day > dl + 1) break;
        const key = `${c.ccn}|${s.day}|${s.shift}`;
        if (!slotIndex.has(key)) slotIndex.set(key, { ccn: c.ccn, slot: s, cap: ctx.ledger.remaining(c.ccn, s, ctx.now) });
        mine.push({ key, cost: chairCost(d, s.day, dl) });
      }
    }
    mine.sort((a, b) => a.cost - b.cost);
    for (const e of mine.slice(0, opts.maxEdges)) edges.push({ pi, ...e });
  });

  const keys = [...slotIndex.keys()];
  const kIdx = new Map(keys.map((k, i) => [k, i]));
  const S = 0;
  const P0 = 1;
  const K0 = P0 + patients.length;
  const T = K0 + keys.length;
  const f = new MinCostFlow(T + 1);
  for (let i = 0; i < patients.length; i++) f.addEdge(S, P0 + i, 1, 0);
  for (const e of edges) f.addEdge(P0 + e.pi, K0 + kIdx.get(e.key)!, 1, e.cost);
  keys.forEach((k, i) => f.addEdge(K0 + i, T, slotIndex.get(k)!.cap, 0));
  f.run(S, T);

  const out: Assignment[] = [];
  const unplaced: Patient[] = [];
  patients.forEach((p, i) => {
    const fl = f.flowsFrom(P0 + i).find((x) => x.flow > 0);
    if (!fl) {
      unplaced.push(p);
      return;
    }
    const info = slotIndex.get(keys[fl.to - K0]!)!;
    const late = info.slot.day > deadlineDay(p.lastTreatmentDay);
    if (late) {
      unplaced.push(p); // try a ride to an on-time chair first
      return;
    }
    out.push(reserve(ctx, p, info.ccn, info.slot, false, "rules: confirmed chair, on time, in reach"));
  });

  // Rides for the ones the flow could not place on time, most overdue first.
  unplaced.sort((a, b) => a.lastTreatmentDay - b.lastTreatmentDay);
  for (const p of unplaced) {
    const dl = deadlineDay(p.lastTreatmentDay);
    let best: { ccn: string; s: Slot; d: number } | null = null;
    const no = ctx.refused?.get(p.id);
    for (const c of confirmed) {
      if (no?.has(c.ccn)) continue;
      const d = distKm(p, c.ccn, w, cache);
      if (d > 80) continue;
      const s = ctx.ledger.openSlots(c.ccn, ctx.now, from, w.days).find((x) => x.day <= dl && rideFree(ctx, x.day));
      if (s && (!best || slotStart(s) < slotStart(best.s) || (slotStart(s) === slotStart(best.s) && d < best.d))) best = { ccn: c.ccn, s, d };
    }
    if (best && best.d > maxTravel(p)) {
      out.push(reserve(ctx, p, best.ccn, best.s, true, "rules: ride booked to a confirmed on-time chair"));
      continue;
    }
    if (best) {
      out.push(reserve(ctx, p, best.ccn, best.s, false, "rules: confirmed on-time chair"));
      continue;
    }
    // Nothing on time anywhere: earliest late chair in reach, so they are treated as soon as possible.
    let late: { ccn: string; s: Slot } | null = null;
    for (const c of confirmed) {
      if (no?.has(c.ccn) || distKm(p, c.ccn, w, cache) > maxTravel(p)) continue;
      const s = ctx.ledger.openSlots(c.ccn, ctx.now, from, w.days)[0];
      if (s && (!late || slotStart(s) < slotStart(late.s))) late = { ccn: c.ccn, s };
    }
    if (late && ctx.allResolved) out.push(reserve(ctx, p, late.ccn, late.s, false, "rules: no on-time chair; earliest late chair"));
  }
  return out;
}

export function oursArm(opts: OursOptions = DEFAULT_OURS): Arm {
  const urgent = (ctx: Ctx, p: Patient) =>
    ctx.allResolved || ctx.now >= opts.holdUntil || deadlineDay(p.lastTreatmentDay) < Math.floor(ctx.now / DAY) + opts.holdDays;
  return {
    name: "OURS agent + rules",
    caller: "agent",
    callsClinics: true,
    replanEvery: 15,
    orderPatients: triageOrder,
    onReached(ctx, p) {
      if (!urgent(ctx, p)) return null;
      return oursMatch(ctx, [p], opts)[0] ?? null;
    },
    replan(ctx) {
      const due = [...ctx.pending].map((id) => ctx.byId.get(id)!).filter((p) => urgent(ctx, p));
      due.sort((a, b) => a.lastTreatmentDay - b.lastTreatmentDay || a.id.localeCompare(b.id));
      return oursMatch(ctx, due, opts);
    },
  };
}

export function allArms(opts: OursOptions = DEFAULT_OURS): Arm[] {
  return [
    nearestArm("B1 staff + nearest open", "staff"),
    sameChainArm,
    chatbotArm,
    nearestArm("B4 agent + nearest open", "agent"),
    oursArm(opts),
  ];
}
