// Random conversations: whatever a caller says, the safety rules of the call scripts hold.
import { describe, expect, it } from "vitest";
import { CallbackDialog, ClinicDialog, PatientDialog, type ChairOffer, type PatientBackend } from "../src/voice/dialogs.js";
import { detectDanger, parseYesNo } from "../src/voice/nlu.js";

const POOL = ["yes", "no", "hmm", "what", "I'm at home", "at my sister's", "70601", "seven zero six zero one", "I can drive", "my son drives me", "the van", "no ride",
  "I have chest pain", "I can't breathe", "maybe", "who is this", "wrong number", "four, two and six", "none", "three each shift", "that's right", "1", "2", "", "okay sure", "nope"];
const offer: ChairOffer = { ccn: "A", clinicName: "Lake Area Dialysis", city: "Sulphur", slot: { day: 1, shift: 0 }, rideBooked: false };

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function backend(log: string[]): PatientBackend {
  return {
    now: () => 600, weekday0: 0,
    findChair: () => offer,
    accept: () => log.push("accept"), decline: () => log.push("decline"),
    locateZip: (z) => (z === "70601" ? { lat: 30, lon: -93 } : null),
    escalate: (r) => log.push(`escalate ${r}`),
  };
}

describe("patient calls with random answers", () => {
  it.each(Array.from({ length: 250 }, (_, i) => i))("random call %i keeps the safety rules", async (seed) => {
    const rnd = lcg(seed + 11);
    const log: string[] = [];
    const d = new PatientDialog({ firstName: "Ana", clinicName: "X" }, backend(log));
    let turns = 0;
    let ended = false;
    while (!ended && turns < 40) {
      const said = POOL[Math.floor(rnd() * POOL.length)]!;
      const before = d.state;
      const t = /^[0-9]$/.test(said) ? await d.onDtmf(said) : await d.onPrompt(said);
      turns++;
      // 1. A danger phrase always ends the call with 911 and is never followed by a booking.
      if (detectDanger(said)) {
        expect(t.end?.reason).toBe("danger");
        expect(t.say.join(" ")).toContain("9 1 1");
        expect(log.includes("accept")).toBe(false);
      }
      // 2. A chair is accepted only on a clear yes (or keypad 1) while a chair is being offered.
      if (log.at(-1) === "accept" && t.end?.reason === "chair confirmed") {
        expect(before).toBe("offer");
        expect(said === "1" || parseYesNo(said) === "yes").toBe(true);
      }
      // 3. Every turn says something.
      expect(t.say.length).toBeGreaterThan(0);
      ended = !!t.end;
    }
    // 4. Every call ends, and soon: at most 3 tries per question, at most 2 chairs offered.
    expect(ended).toBe(true);
    expect(turns).toBeLessThanOrEqual(20);
    expect(log.filter((x) => x === "accept").length).toBeLessThanOrEqual(1);
  });
});

describe("clinic calls with random answers", () => {
  it.each(Array.from({ length: 150 }, (_, i) => i))("random call %i stores chairs only after a read back yes", async (seed) => {
    const rnd = lcg(seed + 999);
    const stored: Array<Record<number, number[]>> = [];
    const d = new ClinicDialog({ networkName: "n", closedCount: 3 }, { now: () => 600, weekday0: 0, days: [1, 2], confirm: (e) => stored.push(e), escalate: () => {} });
    let ended = false;
    for (let turns = 0; !ended && turns < 40; turns++) {
      const said = POOL[Math.floor(rnd() * POOL.length)]!;
      const before = d.state;
      const t = await d.onPrompt(said);
      if (stored.length > 0 && t.end?.reason === "capacity confirmed") expect(before).toBe("readback");
      if (t.end?.reason === "capacity confirmed") for (const row of Object.values(stored[0]!)) for (const n of row) expect(n).toBeGreaterThanOrEqual(0);
      ended = !!t.end;
    }
    expect(stored.length).toBeLessThanOrEqual(1);
  });
});

describe("call backs with random answers", () => {
  it.each(Array.from({ length: 100 }, (_, i) => i))("random call back %i accepts only on yes", async (seed) => {
    const rnd = lcg(seed + 5);
    const log: string[] = [];
    const d = new CallbackDialog({ firstName: "Ana" }, offer, backend(log));
    let ended = false;
    for (let turns = 0; !ended && turns < 10; turns++) {
      const said = POOL[Math.floor(rnd() * POOL.length)]!;
      const t = /^[0-9]$/.test(said) ? await d.onDtmf(said) : await d.onPrompt(said);
      if (log.at(-1) === "accept") expect(said === "1" || parseYesNo(said) === "yes").toBe(true);
      if (detectDanger(said)) expect(t.end?.reason).toBe("danger");
      ended = !!t.end;
    }
    expect(ended).toBe(true);
  });
});
