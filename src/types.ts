// Shared types. Time in the simulation is minutes since 00:00 on day 0 (the day the clinics close).

export interface Clinic {
  ccn: string;
  name: string;
  city: string;
  state: string;
  zip: string;
  county: string;
  chain: string;
  network: string;
  phone: string;
  stations: number;
  lateShift: boolean;
  lat: number;
  lon: number;
}

export type Schedule = "MWF" | "TTS";
/** How the patient can get to a clinic. */
export type Ride = "own_car" | "family" | "paratransit" | "none";
export type PhoneKind = "cell" | "landline";

/** A shift on a given day: 0 = 06:00, 1 = 11:00, 2 = 16:00, 3 = 21:00 (added late shift). */
export interface Slot {
  day: number;
  shift: number;
}

export interface Patient {
  id: string;
  homeClinic: string;
  schedule: Schedule;
  shift: number;
  /** Day of the last treatment, relative to day 0 (usually 0, -1, -2 or -3). */
  lastTreatmentDay: number;
  /** Where the patient is now (may differ from home if they evacuated). Hidden until reached. */
  lat: number;
  lon: number;
  evacuated: boolean;
  ride: Ride;
  phone: PhoneKind;
  /** Chance that one call attempt is answered. Same in every arm. */
  answerProb: number;
  /** Chance that the emergency contact answers and knows where they are; 0 if none on file. */
  contactProb: number;
  /** Chance an unreached patient finds care by themselves on their due day (goes to nearest open clinic). */
  selfDirectProb: number;
}

/** Hidden truth about an open clinic: how many extra patients it can really treat per shift. */
export interface ClinicTruth {
  ccn: string;
  open: boolean;
  /** Extra chairs per day per shift index (0..3) the clinic will offer once asked. */
  extra: number[][];
  /** Chance one call attempt to the clinic's front desk is answered. */
  answerProb: number;
}

export interface Assignment {
  patientId: string;
  ccn: string;
  slot: Slot;
  /** Minute when the patient was told. */
  toldAt: number;
  rideBooked: boolean;
  reason: string;
}
