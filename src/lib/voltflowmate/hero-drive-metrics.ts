import type {
  VoltflowMateLiveSnapshotRow,
  VoltflowMateTripRow,
  ChargingSessionRow,
} from "@/types/database";
import { sanitizeTripDistances } from "./trip-distance-plausibility.ts";
import { weightedAvgConsumptionKwh100 } from "./trip-metrics.ts";
import {
  measureSocDischargeWindow,
  MIN_SOC_DISCHARGE_DELTA_PERCENT,
  SOC_DISCHARGE_WINDOW_KM,
} from "./soc-discharge-window.ts";

// Cloud summaries and daemon telemetry disagree on trip boundaries by up to a
// few minutes (energydata rows start earlier and can end much later).
const TRIP_TWIN_TOLERANCE_MS = 5 * 60_000;

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function tripIntervalMs(trip: VoltflowMateTripRow): [number, number] | null {
  const start = Date.parse(trip.started_at);
  if (!Number.isFinite(start)) return null;
  const end = Date.parse(
    trip.ended_at ?? trip.last_device_time ?? trip.started_at,
  );
  return [start, Number.isFinite(end) ? Math.max(start, end) : start];
}

function overlapsAny(
  interval: [number, number],
  others: [number, number][],
): boolean {
  return others.some(
    ([start, end]) =>
      interval[0] <= end + TRIP_TWIN_TOLERANCE_MS &&
      interval[1] >= start - TRIP_TWIN_TOLERANCE_MS,
  );
}

function intervalsOf(trips: VoltflowMateTripRow[]): [number, number][] {
  return trips
    .map(tripIntervalMs)
    .filter((interval): interval is [number, number] => interval != null);
}

/**
 * A 1–2 sample, distance-less server-owned trip: what an untagged sample opens when it
 * reaches ingest before the app's client-tagged batch for the same drive (docs/TRIPS.md).
 */
function isLegacyTripStub(trip: VoltflowMateTripRow): boolean {
  return (
    trip.source !== "byd_energydata" &&
    trip.client_trip !== true &&
    trip.sample_count <= 2 &&
    (finiteNumber(trip.distance_km) ?? 0) <= 0.1
  );
}

/**
 * One row per drive. `byd_energydata` cloud trip summaries duplicate the trips the
 * Mate telemetry daemon already records. Drop an energydata row when a telemetry trip
 * overlaps it in time; keep it when no telemetry twin exists (e.g. the daemon was
 * offline for that trip). Whether a car syncs energydata tracks firmware, not model
 * generation — DiLink 3 (gen1_2024) cars produce them too — so this keys purely on the
 * presence of energydata rows in the list, never on `model_generation`.
 *
 * Also drops a legacy stub ({@link isLegacyTripStub}) that overlaps a client trip:
 * the server stops creating them in migration `20261012120000`, this hides any left.
 */
export function dedupeTripsBySource(
  trips: VoltflowMateTripRow[],
): VoltflowMateTripRow[] {
  const telemetryIntervals = intervalsOf(
    trips.filter((trip) => trip.source !== "byd_energydata"),
  );
  if (telemetryIntervals.length === 0) return trips;
  const clientIntervals = intervalsOf(
    trips.filter((trip) => trip.client_trip === true),
  );

  return trips.filter((trip) => {
    const interval = tripIntervalMs(trip);
    if (!interval) return true;
    if (trip.source === "byd_energydata") {
      return !overlapsAny(interval, telemetryIntervals);
    }
    return !(isLegacyTripStub(trip) && overlapsAny(interval, clientIntervals));
  });
}

/**
 * The shared "make this trip list trustworthy" step: one row per drive
 * ({@link dedupeTripsBySource}), then an implausible (odometer-scale) `distance_km`
 * nulled so no total, consumption or range figure uses it (BACKLOG.md stage 1b).
 * Use this for anything that displays or sums trips. The range-trust grader is the one
 * exception: it needs the raw distance so it can skip the whole cycle.
 */
export function cleanTrips(
  trips: VoltflowMateTripRow[],
): VoltflowMateTripRow[] {
  return sanitizeTripDistances(dedupeTripsBySource(trips));
}

function sessionAnchorMs(session: ChargingSessionRow): number {
  if (session.stopped_at) return Date.parse(session.stopped_at);
  if (session.started_at) return Date.parse(session.started_at);
  return Date.parse(session.created_at);
}

export function findLastFinishedChargeSession(
  sessions: ChargingSessionRow[],
  carId: string | null,
): ChargingSessionRow | null {
  if (!carId) return null;

  const finished = sessions.filter(
    (session) =>
      session.car_id === carId &&
      (session.status === "completed" || session.status === "stopped") &&
      (session.stopped_at != null || session.started_at != null),
  );
  if (finished.length === 0) return null;

  return (
    [...finished].sort(
      (left, right) => sessionAnchorMs(right) - sessionAnchorMs(left),
    )[0] ?? null
  );
}

/**
 * The server's per-trip `distance_km`, also for an open trip (ingest updates it on every
 * delivered batch). Never the snapshot's raw `current_trip_distance_km`: some cars do not
 * reset that meter across a charge or a new drive, so it carries earlier trips' distance.
 */
export function tripDistanceKm(trip: VoltflowMateTripRow): number | null {
  return finiteNumber(trip.distance_km);
}

export function sumDistanceSinceCharge(
  trips: VoltflowMateTripRow[],
  anchorStoppedAt: string | null,
): number | null {
  if (!anchorStoppedAt) return null;

  const anchorMs = Date.parse(anchorStoppedAt);
  if (!Number.isFinite(anchorMs)) return null;

  let sum = 0;
  let hasAny = false;

  for (const trip of trips) {
    const startedMs = Date.parse(trip.started_at);
    if (!Number.isFinite(startedMs) || startedMs < anchorMs) continue;

    const distance = tripDistanceKm(trip);
    if (distance == null || distance < 0) continue;

    sum += distance;
    hasAny = true;
  }

  return hasAny ? sum : 0;
}

export type ResolveKmPerPercentSocInput = {
  /** Deduped trips, newest first (as returned by `bydmate_trips` ordered by started_at desc). */
  trips: VoltflowMateTripRow[];
  liveSoc: number | null | undefined;
  batteryCapacityKwh: number | null | undefined;
  consumptionKwh100: number | null | undefined;
};

export type KmPerPercentBasis =
  | {
      source: "window";
      kmPerPercent: number;
      distanceKm: number;
      drivingSocDelta: number;
      parkedSocDelta: number;
      totalSocDelta: number;
      tripCount: number;
    }
  | {
      source: "consumption";
      kmPerPercent: number;
      batteryCapacityKwh: number;
      consumptionKwh100: number;
    };

export type ParkedWindowEnergy = {
  energyKwh: number;
  consumptionKwh100: number;
  distanceKm: number;
  totalSocDelta: number | null;
  fromSocWindow: boolean;
};

/**
 * Resolves measured km per 1% SOC over the rolling ~50 km trip window using
 * actual total battery SOC spent (driving SOC drop + preheating / parked drain
 * between trips and post-trip live SOC drop, breaking automatically at charges).
 * Falls back to `batteryCapacityKwh / consumptionKwh100` only when the window
 * yields less than 1% total SOC drop.
 */
export function resolveKmPerPercentSocDetails(
  input: ResolveKmPerPercentSocInput,
): KmPerPercentBasis | null {
  const { trips, liveSoc, batteryCapacityKwh, consumptionKwh100 } = input;
  const latestTrip = trips[0] ?? null;
  const socWindow = measureSocDischargeWindow(
    trips,
    liveSoc,
    SOC_DISCHARGE_WINDOW_KM,
  );

  if (
    socWindow.distanceKm > 0 &&
    socWindow.totalSocDelta >= MIN_SOC_DISCHARGE_DELTA_PERCENT
  ) {
    const kmPerPercent = socWindow.distanceKm / socWindow.totalSocDelta;
    if (Number.isFinite(kmPerPercent) && kmPerPercent > 0) {
      return {
        source: "window",
        kmPerPercent,
        distanceKm: socWindow.distanceKm,
        drivingSocDelta: socWindow.drivingSocDelta,
        parkedSocDelta: socWindow.parkedSocDelta,
        totalSocDelta: socWindow.totalSocDelta,
        tripCount: socWindow.tripCount,
      };
    }
  }

  const capacity = finiteNumber(batteryCapacityKwh);
  const liveConsumption = finiteNumber(consumptionKwh100);
  const tripConsumption = finiteNumber(latestTrip?.avg_consumption_kwh_100km);
  const fallbackConsumption =
    liveConsumption != null && liveConsumption > 0
      ? liveConsumption
      : tripConsumption;
  const kmPerPercent = resolveKmPerPercentFromConsumption(
    capacity,
    fallbackConsumption,
  );
  if (kmPerPercent != null && capacity != null && fallbackConsumption != null) {
    return {
      source: "consumption",
      kmPerPercent,
      batteryCapacityKwh: capacity,
      consumptionKwh100: fallbackConsumption,
    };
  }

  return null;
}

export function resolveKmPerPercentSoc(
  input: ResolveKmPerPercentSocInput,
): number | null {
  return resolveKmPerPercentSocDetails(input)?.kmPerPercent ?? null;
}

/**
 * Resolves 50-km energy consumption for the parked hero tile. Prefers actual
 * SOC-derived consumption over the ~50 km window (including preheating and
 * parked drain) when battery capacity and SOC deltas are available; otherwise
 * falls back to distance-weighted trip consumption.
 */
export function resolveParkedWindowEnergy({
  kmPerPercentBasis,
  rangeEstimateTrips,
  batteryCapacityKwh,
}: {
  kmPerPercentBasis: KmPerPercentBasis | null;
  rangeEstimateTrips: VoltflowMateTripRow[];
  batteryCapacityKwh: number | null | undefined;
}): ParkedWindowEnergy | null {
  const capacity = finiteNumber(batteryCapacityKwh);
  if (
    kmPerPercentBasis?.source === "window" &&
    capacity != null &&
    capacity > 0 &&
    kmPerPercentBasis.kmPerPercent > 0
  ) {
    const consumptionKwh100 = capacity / kmPerPercentBasis.kmPerPercent;
    if (Number.isFinite(consumptionKwh100) && consumptionKwh100 > 0) {
      return {
        energyKwh: consumptionKwh100 / 2,
        consumptionKwh100,
        distanceKm: kmPerPercentBasis.distanceKm,
        totalSocDelta: kmPerPercentBasis.totalSocDelta,
        fromSocWindow: true,
      };
    }
  }

  const avg = weightedAvgConsumptionKwh100(rangeEstimateTrips);
  if (avg != null && avg > 0) {
    const distanceKm = rangeEstimateTrips.reduce(
      (sum, trip) => sum + Math.max(0, tripDistanceKm(trip) ?? 0),
      0,
    );
    return {
      energyKwh: avg / 2,
      consumptionKwh100: avg,
      distanceKm,
      totalSocDelta: null,
      fromSocWindow: false,
    };
  }

  return null;
}

/**
 * Trips (newest first) covering a rolling ~50 km window for AI Distance to blend
 * consumption over recent driving instead of a single latest trip. Selects by raw
 * distance only — a trip missing SOC data still counts toward the window, since AI
 * Distance applies its own consumption filters, not SOC.
 */
export function selectTripsWithinDistanceWindow(
  trips: VoltflowMateTripRow[],
  windowKm: number = SOC_DISCHARGE_WINDOW_KM,
): VoltflowMateTripRow[] {
  const selected: VoltflowMateTripRow[] = [];
  let total = 0;

  for (let i = 0; i < trips.length && total < windowKm; i += 1) {
    const trip = trips[i];
    const distance = tripDistanceKm(trip);
    selected.push(trip);
    if (distance != null && distance > 0) total += distance;
  }

  return selected;
}

function resolveKmPerPercentFromConsumption(
  batteryCapacityKwh: number | null | undefined,
  consumptionKwh100: number | null | undefined,
): number | null {
  const capacity = finiteNumber(batteryCapacityKwh);
  const consumption = finiteNumber(consumptionKwh100);
  if (
    capacity == null ||
    capacity <= 0 ||
    consumption == null ||
    consumption <= 0
  )
    return null;

  const kmPerPercent = capacity / consumption;
  return Number.isFinite(kmPerPercent) && kmPerPercent > 0
    ? kmPerPercent
    : null;
}

export function computeHeroDriveMetrics({
  sessions,
  carId,
  trips,
  snapshot,
  batteryCapacityKwh,
}: {
  sessions: ChargingSessionRow[];
  carId: string | null;
  trips: VoltflowMateTripRow[];
  snapshot: Pick<VoltflowMateLiveSnapshotRow, "telemetry">;
  batteryCapacityKwh: number | null;
}): {
  distanceSinceChargeKm: number | null;
  kmPerPercentSoc: number | null;
  kmPerPercentBasis: KmPerPercentBasis | null;
  parkedWindowEnergy: ParkedWindowEnergy | null;
  /** Rolling ~50 km window shared by AI Distance and Math Distance. */
  rangeEstimateTrips: VoltflowMateTripRow[];
} {
  const lastCharge = findLastFinishedChargeSession(sessions, carId);
  const anchorStoppedAt =
    lastCharge?.stopped_at ?? lastCharge?.started_at ?? null;
  const dedupedTrips = cleanTrips(trips);
  const rangeEstimateTrips = selectTripsWithinDistanceWindow(dedupedTrips);
  const kmPerPercentBasis = resolveKmPerPercentSocDetails({
    trips: dedupedTrips,
    liveSoc: snapshot.telemetry.soc,
    batteryCapacityKwh,
    consumptionKwh100: snapshot.telemetry.current_trip_consumption_kwh_100km,
  });

  return {
    distanceSinceChargeKm: sumDistanceSinceCharge(dedupedTrips, anchorStoppedAt),
    kmPerPercentSoc: kmPerPercentBasis?.kmPerPercent ?? null,
    kmPerPercentBasis,
    parkedWindowEnergy: resolveParkedWindowEnergy({
      kmPerPercentBasis,
      rangeEstimateTrips,
      batteryCapacityKwh,
    }),
    rangeEstimateTrips,
  };
}

export function formatHeroDistanceKm(km: number | null | undefined): string {
  if (typeof km !== "number" || !Number.isFinite(km)) return "—";
  return `${km.toFixed(1)} km`;
}

export function formatKmPerPercent(km: number | null | undefined): string {
  if (typeof km !== "number" || !Number.isFinite(km)) return "—";
  return `${km.toFixed(1)} `;
}
