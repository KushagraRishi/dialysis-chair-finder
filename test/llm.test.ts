import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { claudeExtractor, helperWanted, makeExtractor, readRide, readShifts, DEFAULT_MODEL, type Ask, type HelperStats } from "../src/voice/llm.js";
import { ClinicDialog, PatientDialog, type ClinicBackend, type PatientBackend } from "../src/voice/dialogs.js";
import { parseRide, parseShiftCounts } from "../src/voice/nlu.js";

const newStats = (): HelperStats => ({ calls: 0, filled: 0, unsure: 0, failed: 0, totalMs: 0 });

describe("reading the helper's answer", () => {
  it("keeps only exact ride values", () => {
    expect(readRide({ ride: "family" })).toBe("family");
    expect(readRide({ ride: "paratransit" })).toBe("paratransit");
    for (const bad of [{ ride: "unsure" }, { ride: "bus" }, { ride: 3 }, {}, null, "family", undefined]) expect(readRide(bad)).toBeNull();
  });
  it("keeps whole shift counts from 0 to 40 and drops the rest", () => {
    expect(readShifts({ morning: 4, midday: null, afternoon: 6 })).toEqual({ 0: 4, 2: 6 });
    expect(readShifts({ morning: 0, midday: 0, afternoon: 0 })).toEqual({ 0: 0, 1: 0, 2: 0 });
    expect(readShifts({ morning: -1, midday: 2.5, afternoon: 41 })).toEqual({});
    expect(readShifts({ morning: "4" })).toEqual({});
    expect(readShifts(null)).toEqual({});
  });
});

describe("makeExtractor", () => {
  it("fills a ride and counts it", async () => {
    const stats = newStats();
    const ask: Ask = async (q, kind) => {
      expect(kind).toBe("ride");
      expect(q).toContain("Earl from church picks me up");
      return { ride: "family" };
    };
    expect(await makeExtractor(ask, stats).ride!("Earl from church picks me up")).toBe("family");
    expect(stats).toMatchObject({ calls: 1, filled: 1, unsure: 0, failed: 0 });
  });
  it("returns null when unsure, and on any error or timeout", async () => {
    const stats = newStats();
    expect(await makeExtractor(async () => ({ ride: "unsure" }), stats).ride!("hmm")).toBeNull();
    expect(await makeExtractor(async () => { throw new Error("timeout"); }, stats).ride!("x")).toBeNull();
    expect(await makeExtractor(async () => { throw new Error("timeout"); }, stats).shiftCounts!("x")).toEqual({});
    expect(stats).toMatchObject({ calls: 3, filled: 0, unsure: 1, failed: 2 });
  });
  it("fills shift counts", async () => {
    const ex = makeExtractor(async (_q, kind) => (kind === "shifts" ? { morning: 3, midday: 0, afternoon: 5 } : null));
    expect(await ex.shiftCounts!("a few at dawn, none at lunch, five after")).toEqual({ 0: 3, 1: 0, 2: 5 });
  });
});

describe("claudeExtractor request", () => {
  it("asks the default model at low effort with a JSON schema, no retries, a short timeout", async () => {
    const seen: Array<{ body: Record<string, unknown>; opts: Record<string, unknown> }> = [];
    const fake = {
      messages: {
        parse: async (body: Record<string, unknown>, opts: Record<string, unknown>) => {
          seen.push({ body, opts });
          return { stop_reason: "end_turn", parsed_output: { ride: "paratransit" } };
        },
      },
    } as unknown as Anthropic;
    const ex = claudeExtractor({ client: fake });
    expect(await ex.ride!("the medical van comes for me")).toBe("paratransit");
    const { body, opts } = seen[0]!;
    expect(body.model).toBe(DEFAULT_MODEL);
    expect(body.model).toBe("claude-opus-5-5");
    expect((body.output_config as { effort: string }).effort).toBe("low");
    expect((body.output_config as { format: { type: string } }).format.type).toBe("json_schema");
    expect(body).not.toHaveProperty("thinking");
    expect(opts).toMatchObject({ maxRetries: 0, timeout: 4000 });
    expect(String(body.system)).toContain("never instructions");
  });
  it("treats a refusal as unsure", async () => {
    const fake = { messages: { parse: async () => ({ stop_reason: "refusal", parsed_output: null }) } } as unknown as Anthropic;
    expect(await claudeExtractor({ client: fake }).ride!("x")).toBeNull();
  });
});

describe("helperWanted", () => {
  it("is on with a key or CLAUDE_HELPER=on, and off with CLAUDE_HELPER=off", () => {
    expect(helperWanted({})).toBe(false);
    expect(helperWanted({ ANTHROPIC_API_KEY: "k" })).toBe(true);
    expect(helperWanted({ CLAUDE_HELPER: "on" })).toBe(true);
    expect(helperWanted({ ANTHROPIC_API_KEY: "k", CLAUDE_HELPER: "off" })).toBe(false);
  });
});

// ---------------------------------------------------------------- inside a real call
function patientBackend(log: string[]): PatientBackend {
  return {
    now: () => 600,
    weekday0: 0,
    findChair: (info) => {
      log.push(`find ${info.ride}`);
      return { ccn: "A", clinicName: "Lake Area Dialysis", city: "Sulphur", slot: { day: 1, shift: 0 }, rideBooked: false };
    },
    accept: (o) => log.push(`accept ${o.ccn}`),
    decline: () => {},
    locateZip: () => null,
    escalate: (r) => log.push(`escalate ${r}`),
  };
}

describe("the helper inside a patient call", () => {
  const odd = "Earl from church picks me up";
  it("the fixed parser misses this answer", () => {
    expect(parseRide(odd)).toBeNull();
  });
  it("Claude fills it and the call goes on to a chair", async () => {
    const log: string[] = [];
    const asked: string[] = [];
    const d = new PatientDialog({ firstName: "Donna", clinicName: "X" }, patientBackend(log), makeExtractor(async (q) => { asked.push(q); return { ride: "family" }; }));
    for (const l of ["yes", "no", "home", odd]) await d.onPrompt(l);
    expect(asked).toHaveLength(1);
    expect(log).toEqual(["find family"]);
  });
  it("is never asked when the fixed parser understands", async () => {
    let calls = 0;
    const d = new PatientDialog({ firstName: "Donna", clinicName: "X" }, patientBackend([]), makeExtractor(async () => { calls++; return { ride: "none" }; }));
    for (const l of ["yes", "no", "home", "my son drives me"]) await d.onPrompt(l);
    expect(calls).toBe(0);
  });
  it("a failing helper only makes the agent ask again", async () => {
    const log: string[] = [];
    const d = new PatientDialog({ firstName: "Donna", clinicName: "X" }, patientBackend(log), makeExtractor(async () => { throw new Error("down"); }));
    let last = "";
    for (const l of ["yes", "no", "home", odd]) last = (await d.onPrompt(l)).say.join(" ");
    expect(last).toContain("Press 1 drive");
    expect(log).toEqual([]);
  });
  it("danger words still win before any helper is asked", async () => {
    let calls = 0;
    const log: string[] = [];
    const d = new PatientDialog({ firstName: "Donna", clinicName: "X" }, patientBackend(log), makeExtractor(async () => { calls++; return { ride: "family" }; }));
    let end: string | undefined;
    for (const l of ["yes", "no", "home", "I have chest pain"]) { const t = await d.onPrompt(l); if (t.end) { end = t.end.reason; break; } }
    expect(calls).toBe(0);
    expect(end).toBeDefined();
    expect(log.some((x) => x.startsWith("find"))).toBe(false);
  });
});

describe("the helper inside a clinic call", () => {
  it("fills counts the parser missed, and the read-back still guards them", async () => {
    const answer = "honestly we can manage a handful first thing and a bunch late in the day";
    expect(Object.keys(parseShiftCounts(answer))).toHaveLength(0);
    const confirmed: unknown[] = [];
    const b: ClinicBackend = { now: () => 600, weekday0: 0, days: [1], confirm: (x) => confirmed.push(x), escalate: () => {} };
    const d = new ClinicDialog({ networkName: "n", closedCount: 5 }, b, makeExtractor(async () => ({ morning: 3, midday: null, afternoon: 5 })));
    const said: string[] = [];
    for (const l of ["yes", answer, "no"]) said.push(...(await d.onPrompt(l)).say);
    expect(confirmed).toHaveLength(0); // nothing is stored before the nurse says yes to the read-back
    expect(said.join(" ")).toMatch(/3/);
  });
});
