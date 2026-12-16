import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanTrips,
  computeHeroDriveMetrics,
  dedupeTripsBySource,
  findLastFinishedChargeSession,
  formatHeroDistanceKm,
  formatKmPerPercent,
  resolveKmPerPercentSoc,
  resolveKmPerPercentSocDetails,
  resolveParkedWindowEnergy,
  selectTripsWithinDistanceWindow,
  sumDistanceSinceCharge,
  tripDistanceKm,
} from "./hero-drive-metrics.ts";

const baseTrip = {
  id: "trip-1",
  user_id: "user-1",
  vehicle_id: "way",
  started_at: "2026-06-16T10:00:00.000Z",
  ended_at: "2026-06-16T10:30:00.000Z",
  last_device_time: "2026-06-16T10:30:00.000Z",
  sample_count: 10,
  track_point_count: 5,
  distance_km: 12,
  soc_start: 90,
  soc_end: 85,
  max_speed_kmh: 80,
  avg_speed_kmh: 40,
  avg_consumption_kwh_100km: 16,
};

test("findLastFinishedChargeSession picks newest finished session for car", () => {
  const sessions = [
    {
      id: "s1",
      car_id: "car-a",
      status: "stopped",
      stopped_at: "2026-06-15T08:00:00.000Z",
      started_at: "2026-06-15T07:00:00.000Z",
      created_at: "2026-06-15T07:00:00.000Z",
    },
    {
      id: "s2",
      car_id: "car-a",
      status: "completed",
      stopped_at: "2026-06-16T06:00:00.000Z",
      started_at: "2026-06-16T05:00:00.000Z",
      created_at: "2026-06-16T05:00:00.000Z",
    },
    {
      id: "s3",
      car_id: "car-b",
      status: "completed",
      stopped_at: "2026-06-16T07:00:00.000Z",
      started_at: "2026-06-16T06:30:00.000Z",
      created_at: "2026-06-16T06:30:00.000Z",
    },
  ];

  const latest = findLastFinishedChargeSession(sessions, "car-a");
  assert.equal(latest?.id, "s2");
});

test("sumDistanceSinceCharge sums trips after anchor, including the open trip's stored distance", () => {
  const trips = [
    {
      ...baseTrip,
      id: "old",
      started_at: "2026-06-15T12:00:00.000Z",
      distance_km: 50,
    },
    {
      ...baseTrip,
      id: "after",
      started_at: "2026-06-16T08:00:00.000Z",
      ended_at: "2026-06-16T08:20:00.000Z",
      distance_km: 8,
    },
    {
      ...baseTrip,
      id: "open",
      started_at: "2026-06-16T09:00:00.000Z",
      ended_at: null,
      distance_km: 3,
    },
  ];

  const total = sumDistanceSinceCharge(trips, "2026-06-16T06:00:00.000Z");
  assert.equal(total, 11);
});

test("tripDistanceKm uses the server distance for an open trip", () => {
  const ongoing = { ...baseTrip, ended_at: null, distance_km: 4 };
  assert.equal(tripDistanceKm(ongoing), 4);
});

// Car `cl`, 2026-10-14: 6.6 km before the charge, 0.4 km after it. The car's trip meter
// did not reset across the charge and read 7.0 — which the tile used to show.
test("distance since charge ignores a trip meter that carried over across the charge", () => {
  const { distanceSinceChargeKm } = computeHeroDriveMetrics({
    sessions: [
      {
        id: "charge",
        car_id: "car-a",
        status: "completed",
        started_at: "2026-10-14T04:44:18.000Z",
        stopped_at: "2026-10-14T09:29:08.000Z",
        created_at: "2026-10-14T04:44:18.000Z",
      },
    ],
    carId: "car-a",
    trips: [
      {
        ...baseTrip,
        id: "after-charge",
        client_trip: true,
        started_at: "2026-10-14T09:39:43.000Z",
        ended_at: null,
        last_device_time: "2026-10-14T09:41:40.000Z",
        distance_km: 0.4,
      },
      {
        ...baseTrip,
        id: "before-charge",
        client_trip: true,
        started_at: "2026-10-14T04:20:03.000Z",
        ended_at: "2026-10-14T04:43:09.000Z",
        distance_km: 6.6,
      },
    ],
    snapshot: { telemetry: { current_trip_distance_km: 7, soc: 99.7 } },
    batteryCapacityKwh: 45,
  });
  assert.equal(distanceSinceChargeKm, 0.4);
});

test("resolveKmPerPercentSoc uses SOC delta for closed trip", () => {
  const kmPerPercent = resolveKmPerPercentSoc({
    trips: [baseTrip],
    liveSoc: null,
    batteryCapacityKwh: 45,
    consumptionKwh100: null,
  });
  assert.ok(kmPerPercent != null && Math.abs(kmPerPercent - 2.4) < 0.001);
});

test("resolveKmPerPercentSoc falls back to consumption when SOC delta is too small", () => {
  const trip = { ...baseTrip, soc_start: 80, soc_end: 79.5, distance_km: 2 };
  const kmPerPercent = resolveKmPerPercentSoc({
    trips: [trip],
    liveSoc: null,
    batteryCapacityKwh: 45,
    consumptionKwh100: 15,
  });
  assert.ok(kmPerPercent != null && Math.abs(kmPerPercent - 3) < 0.001);
});

test("resolveKmPerPercentSoc sums a ~50 km window including inter-trip preheating/parked SOC drain", () => {
  // Newest first, as bydmate_trips is queried (started_at desc).
  // Driving SOC: 5% + 10% + 20% = 35%.
  // Inter-trip parked/preheat gaps: (57 - 55) = 2% before t3, (70 - 67) = 3% before t2 -> 5%.
  // Total: 60 km / (35% + 5%) = 60 / 40 = 1.5 km/%.
  const trips = [
    { ...baseTrip, id: "t3", distance_km: 10, soc_start: 55, soc_end: 50 },
    { ...baseTrip, id: "t2", distance_km: 20, soc_start: 67, soc_end: 57 },
    { ...baseTrip, id: "t1", distance_km: 30, soc_start: 90, soc_end: 70 },
  ];
  const details = resolveKmPerPercentSocDetails({
    trips,
    liveSoc: 50,
    batteryCapacityKwh: 45,
    consumptionKwh100: null,
  });
  assert.equal(details?.source, "window");
  assert.equal(details?.distanceKm, 60);
  assert.equal(details?.drivingSocDelta, 35);
  assert.equal(details?.parkedSocDelta, 5);
  assert.equal(details?.totalSocDelta, 40);
  assert.ok(details != null && Math.abs(details.kmPerPercent - 1.5) < 0.001);
});

test("resolveKmPerPercentSoc breaks parked gaps at charging sessions and includes post-trip live drain", () => {
  // Cycle 2 (after charge to ~99%): t3 drove 5 km (93.1 -> 90.0), preheat 1.8% from t2 (94.9 -> 93.1),
  // liveSoc now 88.5 -> 1.5% post-trip preheat.
  // Between t1 (ended 28.7) and t2 (started 98.2) was a charge -> gap is negative -> 0.
  const trips = [
    { ...baseTrip, id: "t3", distance_km: 5, soc_start: 93.1, soc_end: 90.0 },
    { ...baseTrip, id: "t2", distance_km: 5.4, soc_start: 98.2, soc_end: 94.9 },
    { ...baseTrip, id: "t1", distance_km: 40, soc_start: 60.0, soc_end: 28.7 },
  ];
  const details = resolveKmPerPercentSocDetails({
    trips,
    liveSoc: 88.5,
    batteryCapacityKwh: 45.1,
    consumptionKwh100: null,
  });
  assert.equal(details?.source, "window");
  assert.ok(details != null && Math.abs(details.distanceKm - 50.4) < 0.001);
  assert.ok(details != null && Math.abs(details.drivingSocDelta - (3.1 + 3.3 + 31.3)) < 0.001);
  assert.ok(details != null && Math.abs(details.parkedSocDelta - (1.5 + 1.8)) < 0.001);
});

test("resolveKmPerPercentSoc ignores implausible >10% gaps and SOC-less offline drives between trips", () => {
  const trips = [
    { ...baseTrip, id: "t3", distance_km: 10, soc_start: 40, soc_end: 35 },
    // 25% missing SOC drop -> unrecorded drive, not parked drain.
    { ...baseTrip, id: "t2", distance_km: 15, soc_start: 70, soc_end: 65 },
    // SOC-less energydata orphan between t2 and t1 explains the 5% gap as driving.
    { ...baseTrip, id: "orphan", source: "byd_energydata", distance_km: 12, soc_start: null, soc_end: null },
    { ...baseTrip, id: "t1", distance_km: 30, soc_start: 90, soc_end: 75 },
  ];
  const details = resolveKmPerPercentSocDetails({
    trips,
    liveSoc: 35,
    batteryCapacityKwh: 45,
    consumptionKwh100: null,
  });
  assert.equal(details?.source, "window");
  assert.equal(details?.drivingSocDelta, 25);
  assert.equal(details?.parkedSocDelta, 0);
});

test("resolveKmPerPercentSoc skips a junk latest trip and keeps walking older ones", () => {
  const junk = {
    ...baseTrip,
    id: "junk",
    distance_km: 0,
    soc_start: 39,
    soc_end: 39,
    ended_at: "2026-06-16T10:05:00.000Z",
  };
  const real = { ...baseTrip, id: "real", distance_km: 22.6, soc_start: 47, soc_end: 39 };
  const kmPerPercent = resolveKmPerPercentSoc({
    trips: [junk, real],
    liveSoc: null,
    batteryCapacityKwh: 45,
    consumptionKwh100: null,
  });
  assert.ok(kmPerPercent != null && Math.abs(kmPerPercent - 22.6 / 8) < 0.001);
});

test("resolveKmPerPercentSoc stops once the window reaches ~50 km", () => {
  const trips = [
    { ...baseTrip, id: "recent", distance_km: 55, soc_start: 90, soc_end: 60 },
    // Should be ignored: window already satisfied by the first trip alone.
    { ...baseTrip, id: "older", distance_km: 100, soc_start: 60, soc_end: 10 },
  ];
  const kmPerPercent = resolveKmPerPercentSoc({
    trips,
    liveSoc: null,
    batteryCapacityKwh: 45,
    consumptionKwh100: null,
  });
  assert.ok(kmPerPercent != null && Math.abs(kmPerPercent - 55 / 30) < 0.001);
});

test("resolveParkedWindowEnergy derives 50 km energy from real SOC usage including parked drain", () => {
  const basis = resolveKmPerPercentSocDetails({
    trips: [
      { ...baseTrip, id: "t2", distance_km: 25, soc_start: 70, soc_end: 55 },
      { ...baseTrip, id: "t1", distance_km: 25, soc_start: 90, soc_end: 75 },
    ],
    liveSoc: 55,
    batteryCapacityKwh: 50,
    consumptionKwh100: null,
  });
  // 50 km, driving 30% + parked 5% = 35% -> 50 / 35 = 1.4286 km/% -> 35 kWh/100km -> 17.5 kWh / 50 km
  const parked = resolveParkedWindowEnergy({
    kmPerPercentBasis: basis,
    rangeEstimateTrips: [],
    batteryCapacityKwh: 50,
  });
  assert.equal(parked?.fromSocWindow, true);
  assert.ok(parked != null && Math.abs(parked.consumptionKwh100 - 35) < 0.001);
  assert.ok(parked != null && Math.abs(parked.energyKwh - 17.5) < 0.001);
});

test("selectTripsWithinDistanceWindow stops once the window is covered and includes a distance-less trip along the way", () => {
  const trips = [
    { ...baseTrip, id: "t3", distance_km: 20 },
    { ...baseTrip, id: "junk", distance_km: 0, soc_start: 60, soc_end: 60 },
    { ...baseTrip, id: "t2", distance_km: 35 },
    { ...baseTrip, id: "t1", distance_km: 100 },
  ];
  const selected = selectTripsWithinDistanceWindow(trips, 50);
  assert.deepEqual(selected.map((trip) => trip.id), ["t3", "junk", "t2"]);
});

test("dedupeTripsBySource drops energydata twins, keeps orphans", () => {
  const telemetryTrip = {
    ...baseTrip,
    id: "tel-1",
    source: "telemetry",
    started_at: "2026-07-06T04:25:45.000Z",
    ended_at: "2026-07-06T04:40:17.000Z",
    distance_km: 5.1,
  };
  const energydataTwin = {
    ...baseTrip,
    id: "byd-1",
    source: "byd_energydata",
    started_at: "2026-07-06T04:23:24.000Z",
    ended_at: "2026-07-06T04:40:34.000Z",
    distance_km: 5,
    soc_start: null,
    soc_end: null,
    sample_count: 0,
  };
  const energydataOrphan = {
    ...baseTrip,
    id: "byd-2",
    source: "byd_energydata",
    started_at: "2026-07-05T10:00:00.000Z",
    ended_at: "2026-07-05T10:20:00.000Z",
    distance_km: 4,
    soc_start: null,
    soc_end: null,
    sample_count: 0,
  };
  const trips = [telemetryTrip, energydataTwin, energydataOrphan];

  // The twin overlapping a telemetry trip is dropped; the orphan (no telemetry
  // twin — daemon was offline) is kept. This holds regardless of the car's
  // declared generation, since energydata capability tracks firmware.
  assert.deepEqual(
    dedupeTripsBySource(trips).map((trip) => trip.id),
    ["tel-1", "byd-2"],
  );

  // Telemetry-only list passes through untouched (nothing to dedupe).
  const telemetryOnly = [telemetryTrip, { ...telemetryTrip, id: "tel-2" }];
  assert.equal(dedupeTripsBySource(telemetryOnly).length, 2);
});

test("dedupeTripsBySource hides a legacy 1-sample stub inside a client trip (way, 2026-10-12)", () => {
  const clientTrip = {
    ...baseTrip,
    id: "client",
    source: "telemetry",
    client_trip: true,
    started_at: "2026-10-12T06:41:47.000Z",
    ended_at: "2026-10-12T06:52:03.000Z",
    sample_count: 526,
    distance_km: 13.9,
  };
  const stub = {
    ...baseTrip,
    id: "stub",
    source: "telemetry",
    client_trip: false,
    started_at: "2026-10-12T06:41:57.000Z",
    ended_at: "2026-10-12T06:41:57.000Z",
    last_device_time: "2026-10-12T06:41:57.000Z",
    sample_count: 1,
    distance_km: 0,
    max_speed_kmh: 13,
  };
  assert.deepEqual(
    dedupeTripsBySource([clientTrip, stub]).map((trip) => trip.id),
    ["client"],
  );

  // A car without client trips keeps its server-owned trips, short ones included.
  const legacyOnly = [
    { ...stub, id: "legacy-short" },
    { ...stub, id: "legacy-long", sample_count: 300, distance_km: 8 },
  ];
  assert.equal(dedupeTripsBySource(legacyOnly).length, 2);

  // A server-owned trip that carries distance is never treated as a stub.
  const realLegacy = { ...stub, id: "legacy-real", sample_count: 2, distance_km: 1.2 };
  assert.deepEqual(
    dedupeTripsBySource([clientTrip, realLegacy]).map((trip) => trip.id),
    ["client", "legacy-real"],
  );
});

test("computeHeroDriveMetrics does not double-count energydata twins", () => {
  const sessions = [
    {
      id: "s1",
      car_id: "car-a",
      status: "stopped",
      stopped_at: "2026-07-03T11:54:40.000Z",
      started_at: "2026-07-03T07:44:57.000Z",
      created_at: "2026-07-03T07:44:57.000Z",
    },
  ];
  const trips = [
    {
      ...baseTrip,
      id: "tel-1",
      source: "telemetry",
      started_at: "2026-07-06T04:25:45.000Z",
      ended_at: "2026-07-06T04:40:17.000Z",
      distance_km: 5.1,
    },
    {
      ...baseTrip,
      id: "byd-1",
      source: "byd_energydata",
      started_at: "2026-07-06T04:23:24.000Z",
      ended_at: "2026-07-06T04:40:34.000Z",
      distance_km: 5,
      soc_start: null,
      soc_end: null,
      sample_count: 0,
    },
  ];

  const metrics = computeHeroDriveMetrics({
    sessions,
    carId: "car-a",
    trips,
    snapshot: { telemetry: {} },
    batteryCapacityKwh: 45.1,
  });
  assert.equal(metrics.distanceSinceChargeKm, 5.1);
});

test("computeHeroDriveMetrics returns null distance without finished session", () => {
  const metrics = computeHeroDriveMetrics({
    sessions: [],
    carId: "car-a",
    trips: [baseTrip],
    snapshot: { telemetry: {} },
    batteryCapacityKwh: 45,
  });
  assert.equal(metrics.distanceSinceChargeKm, null);
});

test("formatters render dash for missing values", () => {
  assert.equal(formatHeroDistanceKm(null), "—");
  assert.equal(formatKmPerPercent(undefined), "—");
  assert.equal(formatHeroDistanceKm(42.18), "42.2 km");
  assert.equal(formatKmPerPercent(4.2), "4.2 ");
});

test("dedupeTripsBySource collapses every telemetry/energydata pair seen on prod (2026-09-30)", () => {
  const tel = (id, start, end) => ({ ...baseTrip, id, source: "telemetry", started_at: start, ended_at: end });
  const byd = (id, start, end) => ({
    ...baseTrip, id, source: "byd_energydata", started_at: start, ended_at: end,
    soc_start: null, soc_end: null, sample_count: 0,
  });
  const trips = [
    tel("t4", "2026-09-30T14:50:51.916Z", "2026-09-30T14:56:50.447Z"),
    byd("b4", "2026-09-30T14:50:35Z", "2026-09-30T14:58:29Z"),
    tel("t3", "2026-09-30T14:35:16.963Z", "2026-09-30T14:37:41.638Z"),
    byd("b3", "2026-09-30T14:35:03Z", "2026-09-30T14:37:54Z"),
    tel("t2", "2026-09-30T14:06:00.549Z", "2026-09-30T14:18:26.210Z"),
    byd("b2", "2026-09-30T14:05:44Z", "2026-09-30T14:18:43Z"),
    tel("t1", "2026-09-30T06:19:51.550Z", "2026-09-30T06:36:25.596Z"),
    byd("b1", "2026-09-30T06:19:34Z", "2026-09-30T06:36:35Z"),
  ];
  assert.deepEqual(dedupeTripsBySource(trips).map((trip) => trip.id), ["t4", "t3", "t2", "t1"]);
});

test("every trip list fetcher dedupes twins in the shared query hook", async () => {
  // Guard against a new fetcher returning raw rows and showing each drive twice again.
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../../hooks/use-voltflowmate-trips-query.ts", import.meta.url), "utf8");
  const rawReads = source.match(/\.from\("bydmate_trips"\)\s*\.select\("\*"\)/g) ?? [];
  // cleanTrips = dedupeTripsBySource + implausible-distance guard (BACKLOG.md stage 1b)
  const dedupes = source.match(/cleanTrips\(\(?data/g) ?? [];
  assert.equal(dedupes.length, rawReads.length);
});

const phantomTrip = {
  ...baseTrip,
  id: "phantom",
  source: "telemetry",
  client_trip: true,
  started_at: "2026-07-06T18:28:49.000Z",
  ended_at: "2026-07-06T18:34:42.000Z",
  last_device_time: "2026-07-06T18:34:42.000Z",
  distance_km: 44122.9,
  soc_start: -1,
};

test("cleanTrips dedupes twins and nulls an odometer-scale distance but keeps the drive", () => {
  const telemetryTrip = {
    ...baseTrip,
    id: "tel-1",
    source: "telemetry",
    started_at: "2026-07-06T04:25:45.000Z",
    ended_at: "2026-07-06T04:40:17.000Z",
    distance_km: 5.1,
  };
  const energydataTwin = {
    ...baseTrip,
    id: "byd-1",
    source: "byd_energydata",
    started_at: "2026-07-06T04:23:24.000Z",
    ended_at: "2026-07-06T04:40:34.000Z",
    distance_km: 5,
  };

  const cleaned = cleanTrips([telemetryTrip, energydataTwin, phantomTrip]);

  assert.deepEqual(
    cleaned.map((trip) => [trip.id, trip.distance_km]),
    [
      ["tel-1", 5.1],
      ["phantom", null],
    ],
  );
  // stored row object is untouched
  assert.equal(phantomTrip.distance_km, 44122.9);
});

test("computeHeroDriveMetrics ignores an odometer-scale trip in distance since last charge", () => {
  const sessions = [
    {
      id: "s1",
      car_id: "car-a",
      status: "stopped",
      stopped_at: "2026-07-03T11:54:40.000Z",
      started_at: "2026-07-03T07:44:57.000Z",
      created_at: "2026-07-03T07:44:57.000Z",
    },
  ];
  const realTrip = {
    ...baseTrip,
    id: "tel-1",
    source: "telemetry",
    started_at: "2026-07-06T04:25:45.000Z",
    ended_at: "2026-07-06T04:40:17.000Z",
    distance_km: 5.1,
  };

  const metrics = computeHeroDriveMetrics({
    sessions,
    carId: "car-a",
    trips: [realTrip, phantomTrip],
    snapshot: { telemetry: {} },
    batteryCapacityKwh: 45.1,
  });

  assert.equal(metrics.distanceSinceChargeKm, 5.1);
});
