import test from "node:test";
import assert from "node:assert/strict";

import {
  explainAiRange,
  explainDistanceSinceCharge,
  explainKmPerPercent,
  explainMathRange,
  explainRecentEnergy,
  explainParkChargeTime,
  explainParkChargeEnergy,
  explainParkChargeCost,
  explainActiveChargeTime,
  explainActiveChargeEnergy,
  explainActiveChargeCost,
  explainTripTractionEnergy,
  explainTripEnergyPerKm,
  explainTripNetConsumption,
  explainTripCost,
} from "./metric-explain.ts";
import { activeChargingTimeLeftSeconds, chargingSecondsToFull, costFromGridEnergy, energyFromGridKwh, energyNeededKwh } from "../../features/charging/_domain/charging-math.ts";
import { estimateVehicleRangeKm } from "./range-estimate.ts";
import { resolveKmPerPercentSoc, resolveKmPerPercentSocDetails, resolveParkedWindowEnergy, sumDistanceSinceCharge } from "./hero-drive-metrics.ts";
import { tripCost, tripEnergyPerKm, tripNetConsumptionKwh100, tripTractionEnergyKwh } from "./trip-metrics.ts";

const snapshot = {
  id: "live", vehicle_id: "car", user_id: "user", source: "BYDMate", schema_version: 1,
  device_time: "2026-08-19T12:00:00Z", received_at: "2026-08-19T12:00:00Z", updated_at: "2026-08-19T12:00:00Z",
  raw_payload: {}, location: {}, diplus: { ac_status: false },
  telemetry: { soc: 64, soh_percent: 96, speed_kmh: 35, outside_temp_c: 18, current_trip_distance_km: 22, current_trip_consumption_kwh_100km: 17 },
};
const trips = [
  { id: "current", started_at: "2026-08-19T11:00:00Z", ended_at: null, last_device_time: null, distance_km: 20, soc_start: 70, soc_end: null, avg_consumption_kwh_100km: 17, sample_count: 50, traction_energy_kwh: 3.6, regen_energy_kwh: .2 },
  { id: "older", started_at: "2026-08-18T11:00:00Z", ended_at: "2026-08-18T12:00:00Z", last_device_time: null, distance_km: 30, soc_start: 80, soc_end: 70, avg_consumption_kwh_100km: 18, sample_count: 80, traction_energy_kwh: 5.5, regen_energy_kwh: .3 },
];
const result = (explanation) => explanation.rows.find((row) => row.kind === "result")?.value;

test("explanation results use the same canonical calculations as hero metrics", () => {
  const estimate = estimateVehicleRangeKm(snapshot, trips, { batteryCapacityKwh: 45 });
  assert.equal(result(explainAiRange({ snapshot, recentTrips: trips, batteryCapacityKwh: 45, estimate })), estimate.estimatedRangeKm);

  const kmPerPercent = resolveKmPerPercentSoc({ trips, liveSoc: 64, batteryCapacityKwh: 45, consumptionKwh100: 17 });
  const kmExplain = explainKmPerPercent({ trips, liveSoc: 64, batteryCapacityKwh: 45, consumptionKwh100: 17 });
  assert.equal(result(kmExplain), kmPerPercent);
  assert.equal(kmExplain.formulaKey, "vehicle.explain.metrics.kmPerPercent.formula");
  assert.equal(kmExplain.rows.find((row) => row.labelKey === "vehicle.explain.rows.tripWindowDistance")?.value, 50);
  assert.equal(kmExplain.rows.find((row) => row.labelKey === "vehicle.explain.rows.drivingSocDelta")?.value, 16);
  assert.equal(kmExplain.rows.find((row) => row.labelKey === "vehicle.explain.rows.parkedSocDelta")?.value, 0);
  assert.equal(kmExplain.rows.find((row) => row.labelKey === "vehicle.explain.rows.totalSocDelta")?.value, 16);
  assert.equal(result(explainMathRange({ soc: 64, kmPerPercentSoc: kmPerPercent, trips, batteryCapacityKwh: 45 })), kmPerPercent * 64);

  const fallbackKmExplain = explainKmPerPercent({
    trips: [{ ...trips[0], soc_start: 70, soc_end: 69.5, ended_at: "2026-08-19T11:05:00Z" }],
    liveSoc: 69.5,
    batteryCapacityKwh: 45,
    consumptionKwh100: 15,
  });
  assert.equal(fallbackKmExplain.formulaKey, "vehicle.explain.metrics.kmPerPercent.fallbackFormula");
  assert.equal(result(fallbackKmExplain), 3);

  const anchor = "2026-08-18T00:00:00Z";
  assert.equal(result(explainDistanceSinceCharge({ trips, anchorStoppedAt: anchor })), sumDistanceSinceCharge(trips, anchor));
  const kmPerPercentBasis = resolveKmPerPercentSocDetails({ trips, liveSoc: 64, batteryCapacityKwh: 45, consumptionKwh100: 17 });
  const parkedWindowEnergy = resolveParkedWindowEnergy({ kmPerPercentBasis, rangeEstimateTrips: trips, batteryCapacityKwh: 45 });
  const energyExplain = explainRecentEnergy({ trips, parkedWindowEnergy });
  assert.equal(result(energyExplain), parkedWindowEnergy?.energyKwh);
  assert.equal(energyExplain.rows.find((row) => row.labelKey === "vehicle.explain.rows.totalSocDelta")?.value, 16);
});

test("missing telemetry still yields inspectable null rows without throwing", () => {
  const emptySnapshot = { ...snapshot, telemetry: { soc: null } };
  const explanations = [
    explainAiRange({ snapshot: emptySnapshot, recentTrips: [], batteryCapacityKwh: null }),
    explainMathRange({ soc: null, kmPerPercentSoc: null, trips: [], batteryCapacityKwh: null }),
    explainKmPerPercent({ trips: [], liveSoc: null, batteryCapacityKwh: null, consumptionKwh100: null }),
    explainDistanceSinceCharge({ trips: [], anchorStoppedAt: null }),
    explainRecentEnergy({ trips: [] }),
  ];
  for (const explanation of explanations) {
    assert.ok(explanation.rows.length > 0);
    assert.equal(result(explanation), null);
    assert.ok(explanation.rows.some((row) => row.value === null));
  }
});

test("dashboard charge explanations match their canonical calculations", () => {
  const common = { batteryCapacityKwh: 60, fromPercent: 42, efficiencyPercent: 90 };
  const gridEnergy = energyFromGridKwh(energyNeededKwh(60, 42, 100), 90);
  const price = 0.31;

  assert.equal(result(explainParkChargeTime({ ...common, powerKw: 65, tariffType: "fast_dc" })), chargingSecondsToFull({ batteryCapacityKwh: 60, currentPercent: 42, efficiencyPercent: 90, powerKw: 65, tariffType: "fast_dc" }));
  assert.equal(result(explainParkChargeEnergy(common)), gridEnergy);
  assert.equal(result(explainParkChargeCost({ ...common, pricePerKwh: price })), costFromGridEnergy(gridEnergy, price));

  const activeSeconds = activeChargingTimeLeftSeconds({ batteryCapacityKwh: 60, currentPercent: 68, efficiencyPercent: 90, powerKw: 44, fallbackSeconds: 9999 });
  assert.equal(result(explainActiveChargeTime({ ...common, fromPercent: 68, powerKw: 44, fallbackSeconds: 9999 })), activeSeconds);
  assert.equal(result(explainActiveChargeEnergy({ ...common, currentPercent: 68 })), energyFromGridKwh(energyNeededKwh(60, 42, 68), 90));
  assert.equal(result(explainActiveChargeCost({ ...common, pricePerKwh: price })), costFromGridEnergy(gridEnergy, price));
});

test("dashboard charge explanations preserve missing inputs as null rows", () => {
  const missing = { batteryCapacityKwh: null, fromPercent: null, efficiencyPercent: null };
  const explanations = [
    explainParkChargeTime({ ...missing, powerKw: null, tariffType: "home" }),
    explainParkChargeEnergy(missing),
    explainParkChargeCost({ ...missing, pricePerKwh: null }),
    explainActiveChargeTime({ ...missing, powerKw: null, fallbackSeconds: null }),
    explainActiveChargeEnergy({ ...missing, currentPercent: null }),
    explainActiveChargeCost({ ...missing, pricePerKwh: null }),
  ];
  for (const explanation of explanations) {
    assert.equal(result(explanation), null);
    assert.ok(explanation.rows.some((row) => row.value === null));
  }
});

test("trip explanations match their canonical calculations", () => {
  const trip = trips[0];
  assert.equal(result(explainTripTractionEnergy(trip)), tripTractionEnergyKwh(trip));
  assert.equal(result(explainTripEnergyPerKm(trip)), tripEnergyPerKm(trip));
  assert.equal(result(explainTripNetConsumption(trip)), tripNetConsumptionKwh100(trip));
  assert.equal(result(explainTripCost({ trip, pricePerKwh: 0.31 })), tripCost(trip, 0.31));
});

test("trip explanations preserve missing inputs as null rows", () => {
  const trip = { ...trips[0], distance_km: null, avg_consumption_kwh_100km: null, traction_energy_kwh: null, regen_energy_kwh: null };
  const explanations = [
    explainTripTractionEnergy(trip),
    explainTripEnergyPerKm(trip),
    explainTripNetConsumption(trip),
    explainTripCost({ trip, pricePerKwh: null }),
  ];
  for (const explanation of explanations) {
    assert.equal(result(explanation), null);
    assert.ok(explanation.rows.some((row) => row.value === null));
  }
});
