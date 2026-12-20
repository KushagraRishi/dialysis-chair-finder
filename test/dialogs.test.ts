import { describe, expect, it } from "vitest";
import { ClinicDialog, PatientDialog, type ChairOffer, type PatientBackend } from "../src/voice/dialogs.js";

const offerA: ChairOffer = { ccn: "A", clinicName: "Lake Area Dialysis", city: "Sulphur", slot: { day: 1, shift: 0 }, rideBooked: false };
const offerB: ChairOffer = { ccn: "B", clinicName: "Bayou Kidney Center", city: "Jennings", slot: { day: 1, shift: 2 }, rideBooked: true };

function backend(offers: Array<ChairOffer | "hold" | null> = [offerA, offerB]) {
  const log: string[] = [];
  const queue = [...offers];
  const b: PatientBackend = {
    now: () => 600,
    weekday0: 0,
    findChair: (info) => {
      log.push(`find ${typeof info.located === "string" ? info.located : "zip"} ${info.ride}`);
      return queue.length ? queue.shift()! : null;
    },
    accept: (o) => log.push(`accept ${o.ccn}`),
    decline: (o) => log.push(`decline ${o.ccn}`),
    locateZip: (z) => (z === "70601" ? { lat: 30.2, lon: -93.2 } : null),
    escalate: (r) => log.push(`escalate ${r}`),
  };
  return { b, log };
}

async function talk(d: PatientDialog | ClinicDialog, lines: string[]) {
  const said: string[] = [];
  let end: string | undefined;
  for (const l of lines) {
    const t = await d.onPrompt(l);
    said.push(...t.say);
    if (t.end) { end = t.end.reason; break; }
  }
  return { said, end };
}

describe("patient call", () => {
  it("places a patient at home with family driving", async () => {
    const { b, log } = backend();
    const d = new PatientDialog({ firstName: "Donna", clinicName: "Lake Charles Dialysis" }, b);
    expect(d.greeting()).toContain("Donna");
    const r = await talk(d, ["yes", "no", "I'm at home", "my son drives me", "yes"]);
    expect(r.end).toBe("chair confirmed");
    expect(log).toEqual(["find home family", "accept A"]);
    expect(r.said.at(-1)).toContain("Lake Area Dialysis in Sulphur, tomorrow at 6 in the morning");
    expect(d.result).toMatchObject({ reached: true, accepted: true, ride: "family", location: "home" });
  });
  it("asks for a ZIP when the patient left home", async () => {
    const { b, log } = backend();
    const d = new PatientDialog({ firstName: "Ray", clinicName: "X" }, b);
    const r = await talk(d, ["yes", "no", "at my sister's", "seven zero six zero one", "I can drive", "yes"]);
    expect(r.end).toBe("chair confirmed");
    expect(log[0]).toBe("find zip own_car");
    expect(r.said.join(" ")).toContain("ZIP code 7 0 6 0 1");
  });
  it("re-asks a ZIP it cannot find", async () => {
    const { b } = backend();
    const d = new PatientDialog({ firstName: "Ray", clinicName: "X" }, b);
    const r = await talk(d, ["yes", "no", "somewhere else", "99999"]);
    expect(r.end).toBeUndefined();
    expect(r.said.at(-1)).toContain("did not find ZIP code 9 9 9 9 9");
  });
  it("offers a second chair after a no, and hands off after two", async () => {
    const { b, log } = backend([offerA, offerB]);
    const d = new PatientDialog({ firstName: "Lee", clinicName: "X" }, b);
    const r = await talk(d, ["yes", "no", "home", "paratransit", "no", "no"]);
    expect(r.end).toBe("declined twice");
    expect(log).toEqual(["find home paratransit", "decline A", "find home paratransit", "decline B", "escalate declined two chairs"]);
    expect(r.said.join(" ")).toContain("I can book a ride for you");
  });
  it("says a booked ride on confirm", async () => {
    const { b } = backend([offerB]);
    const d = new PatientDialog({ firstName: "Lee", clinicName: "X" }, b);
    const r = await talk(d, ["yes", "no", "home", "no ride", "yes"]);
    expect(r.said.at(-1)).toContain("A ride is booked");
  });
  it("tells a held patient we will call back, and gives diet advice", async () => {
    const { b } = backend(["hold"]);
    const d = new PatientDialog({ firstName: "Ana", clinicName: "X" }, b);
    const r = await talk(d, ["yes", "no", "home", "I drive"]);
    expect(r.end).toBe("held for call back");
    expect(d.result.held).toBe(true);
    expect(r.said.at(-1)).toContain("emergency kidney diet your care team gave you");
  });
  it("hands off when no chair can be found", async () => {
    const { b, log } = backend([null]);
    const d = new PatientDialog({ firstName: "Ana", clinicName: "X" }, b);
    const r = await talk(d, ["yes", "no", "home", "nobody"]);
    expect(r.end).toBe("no chair");
    expect(log).toContain("escalate no chair found");
  });
  it.each([
    ["at the start", ["I have chest pain"]],
    ["at the safety question", ["yes", "yes"]],
    ["in the middle", ["yes", "no", "home", "I can't breathe"]],
    ["at the offer", ["yes", "no", "home", "I drive", "my heart is racing"]],
  ])("sends danger to 911 %s", async (_n, lines) => {
    const { b, log } = backend();
    const d = new PatientDialog({ firstName: "Ana", clinicName: "X" }, b);
    const r = await talk(d, lines);
    expect(r.end).toBe("danger");
    expect(r.said.at(-1)).toContain("9 1 1");
    expect(log.some((l) => l.startsWith("escalate danger"))).toBe(true);
    expect(log.some((l) => l.startsWith("accept"))).toBe(false);
  });
  it("handles someone else answering", async () => {
    const { b } = backend();
    const d = new PatientDialog({ firstName: "Ana", clinicName: "X" }, b);
    const r = await talk(d, ["this is her daughter"]);
    expect(r.end).toBe("wrong person");
    expect(d.result.reached).toBe(false);
  });
  it("gives up kindly after three unclear answers", async () => {
    const { b, log } = backend();
    const d = new PatientDialog({ firstName: "Ana", clinicName: "X" }, b);
    const r = await talk(d, ["hmm", "what", "the wind"]);
    expect(r.end).toBe("not understood");
    expect(log).toContain("escalate could not understand");
  });
  it("works with keypad digits only", async () => {
    const { b, log } = backend();
    const d = new PatientDialog({ firstName: "Ana", clinicName: "X" }, b);
    for (const k of ["1", "2", "1", "2"]) await d.onDtmf(k);
    const t = await d.onDtmf("1");
    expect(t.end?.reason).toBe("chair confirmed");
    expect(log).toEqual(["find home family", "accept A"]);
  });
  it("never confirms a chair without a yes", async () => {
    const { b, log } = backend();
    const d = new PatientDialog({ firstName: "Ana", clinicName: "X" }, b);
    await talk(d, ["yes", "no", "home", "I drive", "maybe", "hmm"]);
    expect(log.some((l) => l.startsWith("accept"))).toBe(false);
  });
});

describe("clinic call", () => {
  function cb() {
    const got: Array<Record<number, number[]>> = [];
    const esc: string[] = [];
    return { got, esc, b: { now: () => 600, weekday0: 0, days: [1, 2], confirm: (e: Record<number, number[]>) => got.push(e), escalate: (r: string) => esc.push(r) } };
  }
  it("collects two days, reads them back and stores only after a yes", async () => {
    const { got, b } = cb();
    const d = new ClinicDialog({ networkName: "the Gulf Coast kidney network", closedCount: 5 }, b);
    expect(d.greeting()).toContain("5 dialysis clinics");
    const r = await talk(d, ["yes we're open", "four, two and six", "none", "six in the morning and two in the afternoon", "eight"]);
    expect(got).toEqual([]);
    expect(r.said.at(-1)).toContain("tomorrow: 4 at 6 in the morning, 2 at 11 in the morning, 6 at 4 in the afternoon");
    expect(r.said.at(-1)).toContain("Wednesday: 6 at 6 in the morning, 2 at 4 in the afternoon, 8 at 9 at night");
    const t = await d.onPrompt("yes that's right");
    expect(t.end?.reason).toBe("capacity confirmed");
    expect(got).toEqual([{ 1: [4, 2, 6, 0], 2: [6, 0, 2, 8] }]);
  });
  it("starts over when the read back is wrong", async () => {
    const { got, b } = cb();
    const d = new ClinicDialog({ networkName: "n", closedCount: 2 }, b);
    await talk(d, ["yes", "1 1 1", "no", "2 2 2", "no", "no"]);
    expect(got).toEqual([]);
    await talk(d, ["3 3 3", "none", "3 3 3", "none", "yes"]);
    expect(got).toEqual([{ 1: [3, 3, 3, 0], 2: [3, 3, 3, 0] }]);
  });
  it("records a clinic that cannot help", async () => {
    const { got, b } = cb();
    const d = new ClinicDialog({ networkName: "n", closedCount: 2 }, b);
    const r = await talk(d, ["no, we're full"]);
    expect(r.end).toBe("clinic cannot help");
    expect(got).toEqual([{}]);
  });
  it("takes zero for a whole day", async () => {
    const { got, b } = cb();
    const d = new ClinicDialog({ networkName: "n", closedCount: 2 }, b);
    await talk(d, ["yes", "zero", "no", "2 2 2", "none", "yes"]);
    expect(got).toEqual([{ 1: [0, 0, 0, 0], 2: [2, 2, 2, 0] }]);
  });
  it("hands off after three unclear answers", async () => {
    const { esc, b } = cb();
    const d = new ClinicDialog({ networkName: "n", closedCount: 2 }, b);
    const r = await talk(d, ["yes", "let me check", "hold on", "uh"]);
    expect(r.end).toBe("not understood");
    expect(esc).toEqual(["clinic answers unclear"]);
  });
  it("uses a model helper only when the rules find nothing", async () => {
    const { got, b } = cb();
    let asked = 0;
    const d = new ClinicDialog({ networkName: "n", closedCount: 2 }, b, { shiftCounts: () => { asked++; return { 0: 5 }; } });
    await talk(d, ["yes", "we can squeeze some folks into the early chairs", "none", "1 1 1", "none", "yes"]);
    expect(asked).toBe(1);
    expect(got[0]![1]).toEqual([5, 0, 0, 0]);
  });
});
