// ZIP code centroids from the Census 2024 ZCTA Gazetteer, so a patient anywhere can give a ZIP.
import { existsSync, readFileSync } from "node:fs";

export function parseZcta(text: string): Map<string, { lat: number; lon: number }> {
  const out = new Map<string, { lat: number; lon: number }>();
  const lines = text.split(/\r?\n/);
  const head = (lines[0] ?? "").split("\t").map((h) => h.trim());
  const iz = head.indexOf("GEOID"), ila = head.indexOf("INTPTLAT"), ilo = head.indexOf("INTPTLONG");
  if (iz < 0 || ila < 0 || ilo < 0) throw new Error("not a ZCTA gazetteer file");
  for (const l of lines.slice(1)) {
    const f = l.split("\t");
    if (f.length <= ilo) continue;
    out.set(f[iz]!.trim(), { lat: Number(f[ila]), lon: Number(f[ilo]) });
  }
  return out;
}

export function loadZcta(path = "data/raw/2024_Gaz_zcta_national.txt"): ((zip: string) => { lat: number; lon: number } | null) | undefined {
  if (!existsSync(path)) return undefined;
  const m = parseZcta(readFileSync(path, "utf8"));
  return (zip) => m.get(zip) ?? null;
}
