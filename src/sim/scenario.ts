// Turns one frozen scenario spec into a world: which real clinics close, what the open ones can
// really offer (hidden until asked), and the simulated patients of the closed clinics.
import type { Clinic, ClinicTruth, Patient, PhoneKind, Ride, Schedule } from "../types.js";
import { MAX_TRAVEL_KM, haversineKm, offsetPoint } from "./geo.js";
import { Rng } from "./rng.js";
import { DAY, SHIFT_COUNT, lastTreatmentDay, onSchedule, weekday } from "./time.js";

export interface AreaSpec {
  state: string;
  county: string; // "*" means every county in the state
  pClose: number;
}

export interface Defaults {
  days: number;
  patientsPerStation: number;
  evacuatedFrac: [number, number];
  rideMix: Record<Ride, number>;
  landlineFrac: number;
  answerProb: [number, number];
  contactProb: number;
  selfDirectProb: number;
  clinicAnswerProb: number;
  offerFactor: [number, number];
  lateShiftAddProb: number;
  candidateRadiusKm: number;
}

export interface ScenarioSpec extends Partial<Omit<Defaults, "answerProb">> {
  id: string;
  split: "tune" | "heldout";
  event: string;
  reference: string;
  areas: AreaSpec[];
  seed: number;
  answerProb?: [number, number];
}

export interface World {
  id: string;
  event: string;
  seed: number;
  days: number;
  weekday0: number;
  closed: Clinic[];
  open: Clinic[];
  truth: Map<string, ClinicTruth>;
  patients: Patient[];
  /** Ride service trips available per day for patients whose own ride cannot reach a chair. */
  ridesPerDay: number;
  params: Defaults;
}

export function buildWorld(
  spec: ScenarioSpec,
  defaults: Defaults,
  clinics: Clinic[],
  overrides: Partial<Defaults> = {},
  replicate = 0,
): World {
  const params: Defaults = { ...defaults, ...stripUndefined(spec), ...overrides } as Defaults;
  const seed = spec.seed + replicate * 104729;
  const rng = new Rng(seed);
  const weekday0 = rng.int(0, 6);

  // 1. Closures: each clinic in a listed county closes with that county's chance.
  const closedSet = new Set<string>();
  let best: { c: Clinic; p: number } | undefined;
  for (const area of spec.areas) {
    for (const c of clinics) {
      if (c.state !== area.state) continue;
      if (area.county !== "*" && c.county.toUpperCase() !== area.county) continue;
      if (!best || area.pClose > best.p || (area.pClose === best.p && c.stations > best.c.stations)) best = { c, p: area.pClose };
      if (rng.chance(area.pClose)) closedSet.add(c.ccn);
    }
  }
  if (closedSet.size === 0 && best) closedSet.add(best.c.ccn);
  if (closedSet.size === 0) throw new Error(`scenario ${spec.id}: no clinic matches its areas`);
  const closed = clinics.filter((c) => closedSet.has(c.ccn));

  // 2. Candidate open clinics: any other clinic within the radius of a closed one.
  const open = clinics.filter(
    (c) =>
      !closedSet.has(c.ccn) &&
      closed.some((k) => haversineKm(c.lat, c.lon, k.lat, k.lon) <= params.candidateRadiusKm),
  );

  // 3. Hidden truth: what each open clinic will really offer once asked.
  const truth = new Map<string, ClinicTruth>();
  for (const c of closed) truth.set(c.ccn, { ccn: c.ccn, open: false, extra: [], answerProb: 0 });
  for (const c of open) {
    const offer = rng.uniform(params.offerFactor[0], params.offerFactor[1]);
    const addsLate = rng.chance(params.lateShiftAddProb);
    const load = (c.stations * params.patientsPerStation) / 6; // own patients per shift on a schedule day
    const spare = Math.max(0, c.stations - load);
    const extra: number[][] = [];
    for (let d = 0; d < params.days; d++) {
      const wd = weekday(weekday0, d);
      const row: number[] = [];
      for (let s = 0; s < SHIFT_COUNT; s++) {
        let n = 0;
        if (wd === 6) n = s <= 1 ? Math.round(c.stations * offer * 0.5) : 0; // Sunday: a special opening
        else if (s <= 2) n = Math.floor(spare * offer);
        else n = addsLate && d >= 1 ? Math.round(c.stations * 0.8 * offer) : 0;
        row.push(n);
      }
      extra.push(row);
    }
    truth.set(c.ccn, { ccn: c.ccn, open: true, extra, answerProb: params.clinicAnswerProb });
  }

  // 4. Patients of the closed clinics.
  const patients: Patient[] = [];
  const evacFrac = rng.uniform(params.evacuatedFrac[0], params.evacuatedFrac[1]);
  for (const c of closed) {
    const n = Math.round(c.stations * params.patientsPerStation);
    for (let i = 0; i < n; i++) {
      const schedule: Schedule = i % 2 === 0 ? "MWF" : "TTS";
      const shift = Math.floor(i / 2) % 3;
      const evacuated = rng.chance(evacFrac);
      const home = offsetPoint(c.lat, c.lon, rng.uniform(0, 15), rng.uniform(0, 2 * Math.PI));
      const here = evacuated ? offsetPoint(c.lat, c.lon, rng.uniform(50, 150), rng.uniform(0, 2 * Math.PI)) : home;
      const ride = rng.pick<Ride>(params.rideMix);
      const phone: PhoneKind = rng.chance(params.landlineFrac) ? "landline" : "cell";
      patients.push({
        id: `${c.ccn}-${String(i + 1).padStart(3, "0")}`,
        homeClinic: c.ccn,
        schedule,
        shift,
        lastTreatmentDay: lastTreatmentDay(schedule, weekday0),
        lat: here.lat,
        lon: here.lon,
        evacuated,
        ride,
        phone,
        answerProb: rng.uniform(params.answerProb[0], params.answerProb[1]),
        contactProb: rng.chance(0.7) ? params.contactProb : 0,
        selfDirectProb: params.selfDirectProb,
      });
    }
  }

  const ridesPerDay = Math.max(2, Math.ceil(patients.length * 0.05));
  return { id: spec.id, event: spec.event, seed, days: params.days, weekday0, closed, open, truth, patients, ridesPerDay, params };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && ["days", "patientsPerStation", "evacuatedFrac", "rideMix", "landlineFrac", "answerProb", "contactProb", "selfDirectProb", "clinicAnswerProb", "offerFactor", "lateShiftAddProb", "candidateRadiusKm"].includes(k))
      (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

export function maxTravel(p: Patient): number {
  return MAX_TRAVEL_KM[p.ride];
}

/** Total minutes in the horizon. */
export function horizonEnd(w: World): number {
  return w.days * DAY;
}

export { onSchedule };
