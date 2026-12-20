// The chair ledger: only chairs a clinic has confirmed on the phone, and who holds each one.
// A reservation can never exceed what the clinic said yes to. That rule is the product's safety line.
import type { Slot } from "../types.js";
import { SHIFT_COUNT, slotStart } from "../sim/time.js";

interface Entry {
  total: number;
  holders: string[];
  confirmedAt: number;
}

export class OverCapacityError extends Error {}

export class ChairLedger {
  private entries = new Map<string, Entry>();
  private clinicsConfirmed = new Map<string, number>();

  private key(ccn: string, s: Slot): string {
    return `${ccn}|${s.day}|${s.shift}`;
  }

  /** Record what a clinic said on the phone: extra chairs per day and shift. */
  confirm(ccn: string, extra: number[][], atMinute: number): void {
    for (let d = 0; d < extra.length; d++) {
      const row = extra[d]!;
      for (let s = 0; s < Math.min(row.length, SHIFT_COUNT); s++) {
        const k = this.key(ccn, { day: d, shift: s });
        const prev = this.entries.get(k);
        if (prev && prev.holders.length > row[s]!) throw new OverCapacityError(`${k}: clinic lowered chairs below holders`);
        this.entries.set(k, { total: row[s]!, holders: prev?.holders ?? [], confirmedAt: atMinute });
      }
    }
    this.clinicsConfirmed.set(ccn, atMinute);
  }

  isConfirmed(ccn: string, now: number): boolean {
    const t = this.clinicsConfirmed.get(ccn);
    return t !== undefined && t <= now;
  }

  confirmedClinics(now: number): string[] {
    return [...this.clinicsConfirmed.entries()].filter(([, t]) => t <= now).map(([c]) => c);
  }

  remaining(ccn: string, s: Slot, now: number): number {
    const e = this.entries.get(this.key(ccn, s));
    if (!e || e.confirmedAt > now) return 0;
    return e.total - e.holders.length;
  }

  reserve(ccn: string, s: Slot, patientId: string, now: number): void {
    const k = this.key(ccn, s);
    const e = this.entries.get(k);
    if (!e || e.confirmedAt > now) throw new OverCapacityError(`${k}: no confirmed chairs`);
    if (e.holders.length >= e.total) throw new OverCapacityError(`${k}: full (${e.total})`);
    if (e.holders.includes(patientId)) throw new OverCapacityError(`${k}: ${patientId} already holds a chair`);
    e.holders.push(patientId);
  }

  release(ccn: string, s: Slot, patientId: string): void {
    const e = this.entries.get(this.key(ccn, s));
    if (!e) return;
    e.holders = e.holders.filter((h) => h !== patientId);
  }

  /** Open slots (with chairs left) at a clinic from a minute on, in time order. */
  openSlots(ccn: string, now: number, fromMinute: number, days: number): Slot[] {
    const out: Slot[] = [];
    for (let d = 0; d < days; d++)
      for (let s = 0; s < SHIFT_COUNT; s++) {
        const slot = { day: d, shift: s };
        if (slotStart(slot) >= fromMinute && this.remaining(ccn, slot, now) > 0) out.push(slot);
      }
    return out.sort((a, b) => slotStart(a) - slotStart(b));
  }

  /** Every holder count must be within its total. Used by tests and by the claims check. */
  audit(): { slots: number; over: number } {
    let over = 0;
    for (const e of this.entries.values()) if (e.holders.length > e.total) over++;
    return { slots: this.entries.size, over };
  }
}
