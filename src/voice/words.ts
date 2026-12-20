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

/** Title case for names that CMS stores in capitals. */
export function speakName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(fmc|bma|dci|llc|inc|us|va)\b/g, (m) => m.toUpperCase())
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\bOf\b/g, "of")
    .replace(/\bDavita\b/g, "DaVita");
}
