// How slots are said out loud.
import type { Slot } from "../types.js";
import { DAY, weekday } from "../sim/time.js";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const SHIFT_SAY = ["6 in the morning", "11 in the morning", "4 in the afternoon", "9 at night"];

export function dayPhrase(slotDay: number, nowMinute: number, weekday0: number): string {
  const today = Math.floor(nowMinute / DAY);
  if (slotDay === today) return "today";
  if (slotDay === today + 1) return "tomorrow";
  return DAYS[weekday(weekday0, slotDay)]!;
}

export function shiftPhrase(shift: number): string {
  return SHIFT_SAY[shift]!;
}

export function slotPhrase(s: Slot, nowMinute: number, weekday0: number): string {
  return `${dayPhrase(s.day, nowMinute, weekday0)} at ${shiftPhrase(s.shift)}`;
}

/** CMS stores names in capitals with short forms. Make them sound right when spoken. */
export function speakName(name: string): string {
  const words: Record<string, string> = { fmcna: "Fresenius", fmc: "Fresenius", fkc: "Fresenius Kidney Care", bma: "BMA", dci: "DCI", llc: "", inc: "", lp: "", dx: "Dialysis", dial: "Dialysis", ctr: "Center", cntr: "Center", hosp: "Hospital", st: "Saint", mt: "Mount", ft: "Fort", n: "North", s: "South", e: "East", w: "West", us: "US", va: "VA", davita: "DaVita", usrc: "US Renal Care", arc: "ARC" };
  return name
    .replace(/[\u2013\u2014-]+/g, " ")
    .replace(/[,.]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      const k = w.toLowerCase();
      if (k in words) return words[k]!;
      if (k === "of" || k === "at" || k === "and" || k === "the") return k;
      return k.charAt(0).toUpperCase() + k.slice(1);
    })
    .filter(Boolean)
    .join(" ")
    .replace(/^(of|at|and|the) /, (m) => m.charAt(0).toUpperCase() + m.slice(1));
}
