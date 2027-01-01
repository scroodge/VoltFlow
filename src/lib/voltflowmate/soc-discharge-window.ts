export const SOC_DISCHARGE_WINDOW_KM = 50;
export const MIN_SOC_DISCHARGE_DELTA_PERCENT = 1;
/**
 * Maximum single inter-trip or post-trip SOC drop attributed to preheating / parked drain.
 * A larger gap without a recorded drive is treated as an unrecorded offline trip rather than
 * parked overhead so it cannot poison consumption or range figures.
 */
export const MAX_PLAUSIBLE_PARKED_SOC_GAP_PERCENT = 10;

export type SocWindowTrip = {
  distance_km?: number | null;
  soc_start?: number | null;
  soc_end?: number | null;
  ended_at?: string | null;
};

export type SocDischargeWindow = {
  distanceKm: number;
  drivingSocDelta: number;
  parkedSocDelta: number;
  totalSocDelta: number;
  tripCount: number;
};

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function validSoc(value: unknown): number | null {
  const soc = finiteNumber(value);
  return soc != null && soc >= 0 && soc <= 100 ? soc : null;
}

/**
 * Measures real battery SOC spent across the newest trips covering ~[windowKm] km:
 *   totalSocDelta = drivingSocDelta + parkedSocDelta
 *
 * - `drivingSocDelta`: sum of (soc_start − soc_end) for qualifying drives in the window
 *   (an open newest trip uses `liveSoc` when available).
 * - `parkedSocDelta`: SOC lost between consecutive drives inside the window (preheating
 *   before departure, idling at 0 km/h, parked phantom drain) plus any post-trip drop
 *   between the newest closed trip's `soc_end` and `liveSoc`.
 * - Charging between trips produces a negative gap (`older.soc_end - newer.soc_start < 0`)
 *   and is ignored automatically.
 * - Gaps above {@link MAX_PLAUSIBLE_PARKED_SOC_GAP_PERCENT} or spanning an intervening
 *   excluded drive (e.g. an offline `byd_energydata` orphan) are skipped so missing
 *   driving telemetry is never counted as parked drain.
 */
export function measureSocDischargeWindow(
  trips: readonly SocWindowTrip[],
  liveSoc?: number | null,
  windowKm: number = SOC_DISCHARGE_WINDOW_KM,
): SocDischargeWindow {
  const included: {
    index: number;
    distance: number;
    socStart: number;
    socEnd: number;
    drivingDelta: number;
  }[] = [];

  let distanceKm = 0;
  let drivingSocDelta = 0;

  for (let i = 0; i < trips.length && distanceKm < windowKm; i += 1) {
    const trip = trips[i];
    const distance = finiteNumber(trip.distance_km);
    const socStart = validSoc(trip.soc_start);
    const isOpenCurrent = i === 0 && trip.ended_at == null;
    const socEnd = isOpenCurrent
      ? (validSoc(liveSoc) ?? validSoc(trip.soc_end))
      : validSoc(trip.soc_end);
    const drivingDelta =
      socStart != null && socEnd != null ? socStart - socEnd : null;

    if (
      distance == null ||
      distance <= 0 ||
      socStart == null ||
      socEnd == null ||
      drivingDelta == null ||
      drivingDelta <= 0
    ) {
      continue;
    }

    included.push({ index: i, distance, socStart, socEnd, drivingDelta });
    distanceKm += distance;
    drivingSocDelta += drivingDelta;
  }

  if (included.length === 0) {
    return {
      distanceKm: 0,
      drivingSocDelta: 0,
      parkedSocDelta: 0,
      totalSocDelta: 0,
      tripCount: 0,
    };
  }

  let parkedSocDelta = 0;

  // Post-trip parked / preheat drain after the newest closed trip.
  const first = included[0];
  const hasDrivingBeforeFirst = trips
    .slice(0, first.index)
    .some((trip) => (finiteNumber(trip.distance_km) ?? 0) > 0);
  const validLiveSoc = validSoc(liveSoc);
  if (
    !hasDrivingBeforeFirst &&
    trips[first.index].ended_at != null &&
    validLiveSoc != null
  ) {
    const postGap = first.socEnd - validLiveSoc;
    if (postGap > 0 && postGap <= MAX_PLAUSIBLE_PARKED_SOC_GAP_PERCENT) {
      parkedSocDelta += postGap;
    }
  }

  // Inter-trip preheat / parked drain between consecutive included drives.
  for (let m = 0; m < included.length - 1; m += 1) {
    const newer = included[m];
    const older = included[m + 1];

    // An intervening positive-distance drive was excluded from the measured
    // window. Its net SOC may be unknown (or zero), so the entire surrounding
    // gap cannot be attributed to parking.
    const hasDrivingBetween = trips
      .slice(newer.index + 1, older.index)
      .some((trip) => (finiteNumber(trip.distance_km) ?? 0) > 0);
    if (hasDrivingBetween) continue;

    const gap = older.socEnd - newer.socStart;
    if (gap > 0 && gap <= MAX_PLAUSIBLE_PARKED_SOC_GAP_PERCENT) {
      parkedSocDelta += gap;
    }
  }

  return {
    distanceKm,
    drivingSocDelta,
    parkedSocDelta,
    totalSocDelta: drivingSocDelta + parkedSocDelta,
    tripCount: included.length,
  };
}
