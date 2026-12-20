import { describe, expect, it } from "vitest";
import { detectDanger, parseNumbers, parseRide, parseShiftCounts, parseYesNo, parseZip, saysHome, saysWrongPerson } from "../src/voice/nlu.js";

describe("yes or no", () => {
  const yes = ["yes", "Yeah.", "yep", "Yup that's me", "correct", "that's right", "sure", "okay", "OK", "sounds good", "I can", "uh huh", "of course", "Yes, this is Donna", "absolutely"];
  const no = ["no", "Nope.", "nah", "I can't", "I cannot make that", "that's wrong", "no way", "No, that is not right", "won't work"];
  const unclear = ["", "hmm", "what?", "who is this calling", "the storm took the roof"];
  it.each(yes)("hears yes in %j", (t) => expect(parseYesNo(t)).toBe("yes"));
  it.each(no)("hears no in %j", (t) => expect(parseYesNo(t)).toBe("no"));
  it.each(unclear)("does not guess on %j", (t) => expect(parseYesNo(t)).toBeNull());
});

describe("numbers", () => {
  const cases: Array<[string, number[]]> = [
    ["four, two and six", [4, 2, 6]],
    ["4 2 6", [4, 2, 6]],
    ["twenty five", [25]],
    ["thirty", [30]],
    ["maybe twelve", [12]],
    ["none", [0]],
    ["no chairs", [0]],
    ["a couple", [2]],
    ["", []],
    ["I don't know", []],
  ];
  it.each(cases)("reads %j", (t, n) => expect(parseNumbers(t)).toEqual(n));
});

describe("chairs per shift", () => {
  const cases: Array<[string, Partial<Record<number, number>>]> = [
    ["four, two and six", { 0: 4, 1: 2, 2: 6 }],
    ["six in the morning and two in the afternoon", { 0: 6, 2: 2 }],
    ["morning none, midday three, afternoon five", { 0: 0, 1: 3, 2: 5 }],
    ["two on each shift", { 0: 2, 1: 2, 2: 2 }],
    ["eight in the morning", { 0: 8 }],
    ["4 at noon", { 1: 4 }],
    ["we're full in the morning and can do 3 in the afternoon", { 0: 0, 2: 3 }],
  ];
  it.each(cases)("reads %j", (t, out) => expect(parseShiftCounts(t)).toEqual(out));
  it("does not invent counts from one number without shift words", () => {
    expect(parseShiftCounts("maybe five")).toEqual({});
  });
});

describe("rides", () => {
  const cases: Array<[string, string | null]> = [
    ["I can drive", "own_car"],
    ["I'll drive myself", "own_car"],
    ["my son takes me", "family"],
    ["my daughter drives me", "family"],
    ["a neighbor", "family"],
    ["I use the van", "paratransit"],
    ["Medicaid transport", "paratransit"],
    ["paratransit", "paratransit"],
    ["I have no ride", "none"],
    ["my car flooded car is gone", "none"],
    ["nobody", "none"],
    ["I'm stuck here", "none"],
    ["what?", null],
  ];
  it.each(cases)("reads %j", (t, r) => expect(parseRide(t)).toBe(r));
});

describe("danger words", () => {
  const danger: Array<[string, string]> = [
    ["I have chest pain", "chest pain"],
    ["my chest hurts", "chest pain"],
    ["I can't breathe very well", "trouble breathing"],
    ["I'm short of breath", "trouble breathing"],
    ["I feel confused", "confusion"],
    ["I passed out this morning", "fainting"],
    ["my heart is racing", "heart rhythm"],
    ["I'm too weak to stand", "severe weakness"],
  ];
  it.each(danger)("catches %j", (t, d) => expect(detectDanger(t)).toBe(d));
  it.each(["no", "I feel fine", "I'm okay, just tired", "my house has no power", "yes I can drive"])("stays quiet on %j", (t) => expect(detectDanger(t)).toBeNull());
});

describe("ZIP codes", () => {
  const cases: Array<[string, string | null]> = [
    ["77002", "77002"],
    ["it's 7 7 0 0 2", "77002"],
    ["seven zero six one five", "70615"],
    ["seven oh six one five", "70615"],
    ["I'm at my sister's in 70601 now", "70601"],
    ["seven seven", null],
    ["", null],
  ];
  it.each(cases)("reads %j", (t, z) => expect(parseZip(t)).toBe(z));
});

describe("place and identity", () => {
  it.each(["I'm home", "at home", "still at my house", "I didn't leave"])("hears home in %j", (t) => expect(saysHome(t)).toBe(true));
  it.each(["at my sister's", "a shelter", "Houston"])("hears not home in %j", (t) => expect(saysHome(t)).toBe(false));
  it.each(["wrong number", "she's not here", "this is her daughter", "I'm his wife"])("hears someone else in %j", (t) => expect(saysWrongPerson(t)).toBe(true));
});

import { speakName } from "../src/voice/words.js";
describe("clinic names said out loud", () => {
  it.each([
    ["FMCNA - CENTRAL LAKE CHARLES DX", "Fresenius Central Lake Charles Dialysis"],
    ["DAVITA LAKE CHARLES SOUTHWEST DIALYSIS", "DaVita Lake Charles Southwest Dialysis"],
    ["ST. JOHN DIAL CTR, LLC", "Saint John Dialysis Center"],
    ["UNIVERSITY OF TEXAS DIALYSIS", "University of Texas Dialysis"],
  ])("%s", (raw, said) => expect(speakName(raw)).toBe(said));
});
