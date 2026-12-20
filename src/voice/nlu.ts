// Rule-based understanding of short phone answers. It is the fallback when no language model is
// configured, and the checker for what a model extracts: every extracted value is read back to the
// caller before it is used.
import type { Ride } from "../types.js";

const norm = (s: string) =>
  ` ${s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim()} `;

const has = (t: string, words: string[]) => words.some((w) => t.includes(` ${w} `));

export type YesNo = "yes" | "no" | null;

export function parseYesNo(text: string): YesNo {
  const t = norm(text);
  const no = has(t, ["no", "nope", "nah", "not really", "can't", "cannot", "can not", "wrong", "that's wrong", "not right", "won't", "no way", "negative"]);
  const yes = has(t, ["yes", "yeah", "yep", "yup", "correct", "right", "sure", "okay", "ok", "that works", "i can", "fine", "sounds good", "si", "absolutely", "of course", "that's right", "uh huh", "mm hmm"]);
  if (no && !(yes && has(t, ["that's right", "correct"]))) return "no";
  if (yes) return "yes";
  return null;
}

const SMALL: Record<string, number> = {
  zero: 0, none: 0, nobody: 0, no: 0, one: 1, a: 1, an: 1, two: 2, couple: 2, three: 3, few: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
};

/** All the counts in a phrase, in order. "four, two and six" -> [4, 2, 6]. "twenty five" -> [25]. */
export function parseNumbers(text: string): number[] {
  const words = norm(text).trim().split(" ");
  const out: number[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (/^\d+$/.test(w)) {
      out.push(Number(w));
      continue;
    }
    if (w === "a" || w === "an" || w === "no") {
      // only as a count when followed by a counting word: "a couple", "a few", "a dozen", "no chairs"
      const nx = words[i + 1];
      if (w === "no" && (nx === "chairs" || nx === "extra" || nx === "patients" || nx === "room" || nx === "space")) out.push(0);
      continue;
    }
    const v = SMALL[w];
    if (v === undefined) continue;
    const tensPart = v >= 20 && v % 10 === 0;
    const nx = words[i + 1] !== undefined ? SMALL[words[i + 1]!] : undefined;
    if (tensPart && nx !== undefined && nx > 0 && nx < 10) {
      out.push(v + nx);
      i++;
    } else out.push(v);
  }
  return out;
}

/** Shift words to shift index. 0 = 6 a.m., 1 = 11 a.m., 2 = 4 p.m., 3 = added 9 p.m. */
const SHIFT_WORDS: Array<[number, string[]]> = [
  [0, ["morning", "early", "first shift", "first", "six am", "6 am", "6am"]],
  [1, ["midday", "noon", "middle", "second shift", "second", "eleven", "11 am", "lunch"]],
  [2, ["afternoon", "third shift", "third", "four pm", "4 pm", "4pm", "after lunch"]],
  [3, ["late", "night", "evening", "nine pm", "9 pm", "9pm", "overnight"]],
];

/**
 * Counts per shift. "six in the morning and two in the afternoon" -> {0: 6, 2: 2}.
 * "four, two and six" (no shift words) -> {0: 4, 1: 2, 2: 6}.
 */
export function parseShiftCounts(text: string): Partial<Record<number, number>> {
  const t = norm(text);
  const out: Partial<Record<number, number>> = {};
  // Split into clauses around "and", commas and "plus".
  const clauses = text
    .toLowerCase()
    .split(/,|;|\.| and | plus | then | but /)
    .map((c) => norm(c));
  let anyShiftWord = false;
  for (const c of clauses) {
    const nums = parseNumbers(c);
    const shift = SHIFT_WORDS.find(([, ws]) => has(c, ws));
    if (shift && nums.length > 0) {
      anyShiftWord = true;
      out[shift[0]] = nums[0]!;
    } else if (shift && has(c, ["none", "nothing", "zero", "no room", "full"])) {
      anyShiftWord = true;
      out[shift[0]] = 0;
    }
  }
  if (!anyShiftWord) {
    const nums = parseNumbers(text);
    if (nums.length >= 3) nums.slice(0, 3).forEach((n, i) => (out[i] = n));
    else if (nums.length === 1 && has(t, ["each", "every", "all", "per shift", "each shift"])) [0, 1, 2].forEach((i) => (out[i] = nums[0]!));
  }
  return out;
}

export function parseRide(text: string): Ride | null {
  const t = norm(text);
  if (has(t, ["no ride", "no car", "nobody", "no one", "no way", "can't get", "cannot get", "don't have a ride", "don't have a car", "stuck", "nothing", "flooded car"])) return "none";
  if (has(t, ["paratransit", "para transit", "van", "medicaid ride", "medicaid transport", "transport service", "dial a ride", "the bus service", "access a ride", "the van", "ambulette", "ride service"])) return "paratransit";
  if (has(t, ["son", "daughter", "husband", "wife", "family", "neighbor", "neighbour", "friend", "sister", "brother", "grandson", "granddaughter", "my kids", "someone drives", "take me", "drives me", "partner"])) return "family";
  if (has(t, ["i drive", "i can drive", "my car", "drive myself", "i'll drive", "i will drive", "my truck", "own car", "i have a car"])) return "own_car";
  return null;
}

/** Danger words that end the scheduling talk and hand off to 911 or a nurse. Kept wide on purpose. */
export function detectDanger(text: string): string | null {
  const t = norm(text);
  const rules: Array<[string, string[]]> = [
    ["chest pain", ["chest pain", "chest hurts", "pain in my chest", "chest is tight", "chest tight"]],
    ["trouble breathing", ["can't breathe", "cannot breathe", "short of breath", "trouble breathing", "hard to breathe", "out of breath", "can't catch my breath", "breathing is bad"]],
    ["confusion", ["confused", "can't think", "don't know where i am"]],
    ["fainting", ["passed out", "fainted", "pass out", "blacking out", "going to faint"]],
    ["heart rhythm", ["heart racing", "heart is racing", "heart skipping", "heart pounding", "palpitations"]],
    ["severe weakness", ["can't move", "too weak", "can't stand", "can't walk"]],
  ];
  for (const [name, ws] of rules) if (has(t, ws)) return name;
  return null;
}

/** A five digit ZIP, said as digits or words ("seven zero six one five"). */
export function parseZip(text: string): string | null {
  const m = text.match(/\b(\d{5})\b/);
  if (m) return m[1]!;
  const digitWords: Record<string, string> = { zero: "0", oh: "0", o: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
  const ds = norm(text).trim().split(" ").map((w) => (/^\d$/.test(w) ? w : digitWords[w] ?? "")).join("");
  const m2 = ds.match(/\d{5}/);
  return m2 ? m2[0] : null;
}

export function saysHome(text: string): boolean {
  const t = norm(text);
  return has(t, ["home", "at home", "my house", "my place", "here at home", "same place", "i'm home", "im home", "haven't left", "didn't leave"]);
}

export function saysWrongPerson(text: string): boolean {
  const t = norm(text);
  return has(t, ["wrong number", "not here", "this is his", "this is her", "i'm his", "i'm her", "she's not", "he's not", "speaking for", "not him", "not her", "who is this"]);
}
