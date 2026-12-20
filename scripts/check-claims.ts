// Every number the README states must match the file it came from. CI runs this.
import { readFileSync } from "node:fs";

interface Claim {
  id: string;
  /** Exact text that must appear in the README. */
  says: string;
  /** Where the number comes from: a JSON file and a dot path inside it. */
  file: string;
  path: string;
  /** How the README shows the number: "int", "pct1" (0.123 -> 12.3), "pts1" (difference, 0.123 -> 12.3), "fixed1". */
  format: "int" | "pct1" | "pts1" | "fixed1";
  /** The number as written in the README text. */
  shown: string;
}

const get = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((x, k) => (x as Record<string, unknown>)?.[k], o);
const fmt = (v: number, f: Claim["format"]) => (f === "int" ? String(Math.round(v)) : f === "fixed1" ? v.toFixed(1) : (100 * v).toFixed(1));

const claims = JSON.parse(readFileSync("docs/claims.json", "utf8")) as Claim[];
const readme = readFileSync("README.md", "utf8");
let bad = 0;
for (const c of claims) {
  const raw = get(JSON.parse(readFileSync(c.file, "utf8")), c.path);
  if (typeof raw !== "number") {
    console.log(`FAIL ${c.id}: ${c.file} ${c.path} is not a number`);
    bad++;
    continue;
  }
  const want = fmt(raw, c.format);
  if (want !== c.shown) {
    console.log(`FAIL ${c.id}: log says ${want}, claim says ${c.shown}`);
    bad++;
  }
  if (!readme.includes(c.says)) {
    console.log(`FAIL ${c.id}: README does not contain "${c.says}"`);
    bad++;
  }
  if (!c.says.includes(c.shown)) {
    console.log(`FAIL ${c.id}: claim text does not show the number ${c.shown}`);
    bad++;
  }
}
console.log(bad ? `${bad} problem(s) in ${claims.length} claims` : `All ${claims.length} claims match their logs.`);
process.exit(bad ? 1 : 0);
