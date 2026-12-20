// Builds data/clinics.json from two public files:
//   data/raw/DFC_FACILITY_2026-10.csv  CMS "Dialysis Facility - Listing by Facility", released 2026-10-22
//   data/raw/2024_Gaz_zcta_national.txt US Census 2024 Gazetteer, ZIP Code Tabulation Areas
// Keeps clinics that offer in-center hemodialysis and places each one at its ZIP's internal point.
import { readFileSync, writeFileSync } from "node:fs";
import { parseCsv } from "../src/data/csv.js";
import type { Clinic } from "../src/types.js";

const csvText = readFileSync("data/raw/DFC_FACILITY_2026-10.csv", "latin1");
const rows = parseCsv(csvText);
const header = rows[0]!;
const col = (name: string): number => {
  const i = header.indexOf(name);
  if (i < 0) throw new Error(`missing column ${name}`);
  return i;
};

const zipPoints = new Map<string, { lat: number; lon: number }>();
for (const line of readFileSync("data/raw/2024_Gaz_zcta_national.txt", "utf8").split("\n").slice(1)) {
  const f = line.trim().split(/\t/).map((x) => x.trim());
  if (f.length < 7) continue;
  zipPoints.set(f[0]!, { lat: Number(f[5]), lon: Number(f[6]) });
}

const clinics: Clinic[] = [];
let noZip = 0;
let notInCenter = 0;
for (const r of rows.slice(1)) {
  if (r.length < header.length) continue;
  if (r[col("Offers in-center hemodialysis")] !== "Yes") {
    notInCenter++;
    continue;
  }
  const zip = r[col("ZIP Code")]!.padStart(5, "0");
  const p = zipPoints.get(zip);
  if (!p) {
    noZip++;
    continue;
  }
  clinics.push({
    ccn: r[col("CMS Certification Number (CCN)")]!,
    name: r[col("Facility Name")]!.trim(),
    city: r[col("City/Town")]!.trim(),
    state: r[col("State")]!.trim(),
    zip,
    county: r[col("County/Parish")]!.trim(),
    chain: r[col("Chain Organization")]!.trim() || "Independent",
    network: r[col("Network")]!.trim(),
    phone: r[col("Telephone Number")]!.trim(),
    stations: Number(r[col("# of Dialysis Stations")]) || 0,
    lateShift: r[col("Late Shift")] === "Yes",
    lat: p.lat,
    lon: p.lon,
  });
}

clinics.sort((a, b) => a.ccn.localeCompare(b.ccn));
writeFileSync("data/clinics.json", JSON.stringify(clinics));
const summary = {
  source: "CMS Dialysis Facility Listing by Facility (2026-10-22) + Census 2024 ZCTA Gazetteer",
  rowsRead: rows.length - 1,
  keptInCenterHemodialysis: clinics.length,
  droppedNotInCenter: notInCenter,
  droppedZipNotFound: noZip,
  stations: clinics.reduce((s, c) => s + c.stations, 0),
};
writeFileSync("data/clinics.summary.json", JSON.stringify(summary, null, 2) + "\n");
console.log(summary);
