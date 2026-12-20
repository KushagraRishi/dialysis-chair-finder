import type { Ride } from "../types.js";

const EARTH_KM = 6371.0088;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Road distance estimate. ASSUMPTION: roads are 1.3 times the straight line. A common rule of thumb;
 * not sourced for disaster detours, which are longer. Used the same way in every arm.
 */
export const ROAD_FACTOR = 1.3;

export function roadKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  return haversineKm(lat1, lon1, lat2, lon2) * ROAD_FACTOR;
}

/**
 * How far one trip can go, by ride. ASSUMPTION, the same in every arm:
 * own car 80 km, family driver 60 km, paratransit 25 km (service areas are local), none 8 km.
 */
export const MAX_TRAVEL_KM: Record<Ride, number> = {
  own_car: 80,
  family: 60,
  paratransit: 25,
  none: 8,
};

/** Move a point by a distance (km) in a direction (radians). */
export function offsetPoint(lat: number, lon: number, km: number, bearing: number): { lat: number; lon: number } {
  const dLat = (km * Math.cos(bearing)) / 111.32;
  const dLon = (km * Math.sin(bearing)) / (111.32 * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lon: lon + dLon };
}
