import { describe, expect, it } from "vitest";
import { MinCostFlow } from "../src/engine/mincostflow.js";

/** Brute force: best assignment of n patients to slots (each slot has a capacity), max count then min cost. */
function brute(cost: (number | null)[][], cap: number[]): [number, number] {
  const n = cost.length;
  let best: [number, number] = [0, 0];
  const used = cap.map(() => 0);
  const rec = (i: number, cnt: number, c: number) => {
    if (i === n) {
      if (cnt > best[0] || (cnt === best[0] && c < best[1])) best = [cnt, c];
      return;
    }
    rec(i + 1, cnt, c);
    cost[i]!.forEach((x, j) => {
      if (x === null || used[j]! >= cap[j]!) return;
      used[j]!++;
      rec(i + 1, cnt + 1, c + x);
      used[j]!--;
    });
  };
  rec(0, 0, 0);
  return best;
}

function solve(cost: (number | null)[][], cap: number[]): [number, number] {
  const n = cost.length, m = cap.length;
  const f = new MinCostFlow(n + m + 2);
  const S = n + m, T = n + m + 1;
  for (let i = 0; i < n; i++) f.addEdge(S, i, 1, 0);
  cost.forEach((row, i) => row.forEach((x, j) => { if (x !== null) f.addEdge(i, n + j, 1, x); }));
  cap.forEach((c, j) => f.addEdge(n + j, T, c, 0));
  return f.run(S, T);
}

describe("min-cost flow", () => {
  it.each(Array.from({ length: 400 }, (_, k) => k))("matches brute force on random assignment problem %i", (k) => {
    let seed = 7 + k * 7919;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const n = 1 + Math.floor(rnd() * 6), m = 1 + Math.floor(rnd() * 4);
    const cost = Array.from({ length: n }, () => Array.from({ length: m }, () => (rnd() < 0.3 ? null : Math.floor(rnd() * 50))));
    const cap = Array.from({ length: m }, () => Math.floor(rnd() * 3));
    expect(solve(cost, cap)).toEqual(brute(cost, cap));
  });
  it("rejects negative and fractional costs", () => {
    const f = new MinCostFlow(2);
    expect(() => f.addEdge(0, 1, 1, -1)).toThrow();
    expect(() => f.addEdge(0, 1, 1, 0.5)).toThrow();
  });
  it("reports flows on forward edges only, including zero-cost edges", () => {
    const f = new MinCostFlow(3);
    f.addEdge(0, 1, 1, 0);
    f.addEdge(1, 2, 1, 0);
    expect(f.run(0, 2)).toEqual([1, 0]);
    expect(f.flowsFrom(1)).toEqual([{ to: 2, flow: 1 }]);
  });
});
