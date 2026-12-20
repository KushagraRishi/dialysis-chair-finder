// Min-cost max-flow by successive shortest paths with Johnson potentials (Dijkstra on reduced costs).
// Used to assign many patients to many confirmed chairs at once. Integer capacities and costs.

interface Edge {
  to: number;
  rev: number;
  cap: number;
  cost: number;
  forward: boolean;
}

export class MinCostFlow {
  private g: Edge[][];
  constructor(private n: number) {
    this.g = Array.from({ length: n }, () => []);
  }

  addEdge(from: number, to: number, cap: number, cost: number): void {
    if (!Number.isInteger(cost) || !Number.isInteger(cap)) throw new Error("integer costs and capacities only");
    if (cost < 0) throw new Error("costs must be non-negative");
    this.g[from]!.push({ to, rev: this.g[to]!.length, cap, cost, forward: true });
    this.g[to]!.push({ to: from, rev: this.g[from]!.length - 1, cap: 0, cost: -cost, forward: false });
  }

  /** Returns [flow, cost]. */
  run(s: number, t: number, maxFlow = Infinity): [number, number] {
    const n = this.n;
    const h = new Array<number>(n).fill(0);
    let flow = 0;
    let cost = 0;
    const dist = new Array<number>(n);
    const prevV = new Array<number>(n);
    const prevE = new Array<number>(n);
    while (flow < maxFlow) {
      dist.fill(Infinity);
      dist[s] = 0;
      const heap = new MinHeap();
      heap.push(0, s);
      while (heap.size > 0) {
        const [d, v] = heap.pop();
        if (d > dist[v]!) continue;
        const edges = this.g[v]!;
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i]!;
          if (e.cap <= 0) continue;
          const nd = d + e.cost + h[v]! - h[e.to]!;
          if (nd < dist[e.to]!) {
            dist[e.to] = nd;
            prevV[e.to] = v;
            prevE[e.to] = i;
            heap.push(nd, e.to);
          }
        }
      }
      if (dist[t] === Infinity) break;
      for (let v = 0; v < n; v++) if (dist[v] !== Infinity) h[v]! += dist[v]!;
      let add = maxFlow - flow;
      for (let v = t; v !== s; v = prevV[v]!) add = Math.min(add, this.g[prevV[v]!]![prevE[v]!]!.cap);
      for (let v = t; v !== s; v = prevV[v]!) {
        const e = this.g[prevV[v]!]![prevE[v]!]!;
        e.cap -= add;
        this.g[v]![e.rev]!.cap += add;
      }
      flow += add;
      cost += add * (h[t]! - h[s]!);
    }
    return [flow, cost];
  }

  /** Flow on edges leaving `from` (only forward edges with original cap > 0). */
  flowsFrom(from: number): Array<{ to: number; flow: number }> {
    const out: Array<{ to: number; flow: number }> = [];
    for (const e of this.g[from]!) {
      if (!e.forward) continue;
      const back = this.g[e.to]![e.rev]!;
      if (back.cap > 0) out.push({ to: e.to, flow: back.cap });
    }
    return out;
  }
}

class MinHeap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size(): number {
    return this.keys.length;
  }
  push(k: number, v: number): void {
    this.keys.push(k);
    this.vals.push(v);
    let i = this.keys.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p]! <= this.keys[i]!) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): [number, number] {
    const k = this.keys[0]!;
    const v = this.vals[0]!;
    const lk = this.keys.pop()!;
    const lv = this.vals.pop()!;
    if (this.keys.length > 0) {
      this.keys[0] = lk;
      this.vals[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.keys.length && this.keys[l]! < this.keys[m]!) m = l;
        if (r < this.keys.length && this.keys[r]! < this.keys[m]!) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return [k, v];
  }
  private swap(a: number, b: number): void {
    [this.keys[a], this.keys[b]] = [this.keys[b]!, this.keys[a]!];
    [this.vals[a], this.vals[b]] = [this.vals[b]!, this.vals[a]!];
  }
}
