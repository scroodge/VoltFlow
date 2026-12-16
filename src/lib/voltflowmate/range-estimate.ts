import { tripNetConsumptionKwh100, weightedAvgConsumptionKwh100 } from "./trip-metrics.ts";
import {
  measureSocDischargeWindow,
  MIN_SOC_DISCHARGE_DELTA_PERCENT,
} from "./soc-discharge-window.ts";
import type { VoltflowMateLiveSnapshotRow, VoltflowMateTripRow } from "@/types/database";

type RangeEstimateSnapshot = Pick<VoltflowMateLiveSnapshotRow, "telemetry" | "diplus">;

const DEFAULT_CONSUMPTION_KWH_100KM = 18.5;
const MIN_FORECAST_CONSUMPTION_KWH_100KM = 8;
const MAX_FORECAST_CONSUMPTION_KWH_100KM = 60;
const MIN_PLAUSIBLE_BATTERY_KWH = 10;
const MAX_PLAUSIBLE_BATTERY_KWH = 200;

type WeightedConsumption = {
  value: number;
  weight: number;
};

export type RangeEstimate = {
  estimatedRangeKm: number | null;
  consumptionKwh100Km: number | null;
};

function validNumber(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function validTempNumber(value: number | null | undefined) {
  const n = validNumber(value);
  return n != null && n >= -50 && n <= 90 ? n : null;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function resolveUsableBatteryKwh(
  batteryCapacityKwh: number | null | undefined,
  sohPercent: number | null | undefined,
): number | null {
  const capacity = validNumber(batteryCapacityKwh);
  if (
    capacity == null ||
    capacity < MIN_PLAUSIBLE_BATTERY_KWH ||
    capacity > MAX_PLAUSIBLE_BATTERY_KWH
  ) {
    return null;
  }
  const soh = validNumber(sohPercent);
  return capacity * (soh != null ? clamp(soh, 70, 105) / 100 : 1);
}

function userMedianConsumption(trips: VoltflowMateTripRow[]): number {
  const consumptions = trips
    .filter((trip) => {
      const c = trip.avg_consumption_kwh_100km;
      const d = trip.distance_km;
      return (
        c != null &&
        c >= MIN_FORECAST_CONSUMPTION_KWH_100KM &&
        c <= MAX_FORECAST_CONSUMPTION_KWH_100KM &&
        d != null &&
        d >= 1 &&
        trip.sample_count >= 3
      );
    })
    .map((trip) => trip.avg_consumption_kwh_100km!);

  if (consumptions.length === 0) return DEFAULT_CONSUMPTION_KWH_100KM;

  const sorted = [...consumptions].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export type VehicleRangeEstimateOptions = {
  batteryCapacityKwh?: number | null;
  /** Reserve SOC in percent (5%-step, 0-40). Energy below it is excluded from the estimate. */
  reserveSocPercent?: number | null;
};

function validReserveSoc(value: number | null | undefined): number {
  const reserve = validNumber(value);
  return reserve != null ? clamp(reserve, 0, 100) : 0;
}

export function estimateVehicleRangeKm(
  snapshot: RangeEstimateSnapshot,
  recentTrips: VoltflowMateTripRow[],
  options: VehicleRangeEstimateOptions = {},
): RangeEstimate {
  const telemetry = snapshot.telemetry;
  const soc = validNumber(telemetry.soc);
  if (soc == null) return { estimatedRangeKm: null, consumptionKwh100Km: null };

  const usableBatteryKwh = resolveUsableBatteryKwh(
    options.batteryCapacityKwh,
    telemetry.soh_percent,
  );
  if (usableBatteryKwh == null || usableBatteryKwh <= 0) {
    return { estimatedRangeKm: null, consumptionKwh100Km: null };
  }
  const usableEnergyKwh =
    usableBatteryKwh * (Math.max(0, clamp(soc, 0, 100) - validReserveSoc(options.reserveSocPercent)) / 100);
  const consumptionKwh100Km = estimateConsumptionKwh100Km(
    snapshot,
    recentTrips,
    usableBatteryKwh,
  );

  if (consumptionKwh100Km == null || consumptionKwh100Km <= 0) {
    return { estimatedRangeKm: null, consumptionKwh100Km: null };
  }

  return {
    estimatedRangeKm: (usableEnergyKwh / consumptionKwh100Km) * 100,
    consumptionKwh100Km,
  };
}

export function parkedOverheadConsumptionKwh100(
  recentTrips: VoltflowMateTripRow[],
  usableBatteryKwh: number | null | undefined,
  liveSoc?: number | null,
): number {
  const usable = validNumber(usableBatteryKwh);
  if (usable == null || usable <= 0) return 0;
  const socWindow = measureSocDischargeWindow(recentTrips, liveSoc);
  if (socWindow.distanceKm <= 0 || socWindow.parkedSocDelta <= 0) return 0;
  const overhead = (usable * socWindow.parkedSocDelta) / socWindow.distanceKm;
  return Number.isFinite(overhead) && overhead > 0 ? overhead : 0;
}

export function estimateRangeFromSoc({
  soc,
  batteryCapacityKwh,
  recentTrips,
  reserveSocPercent,
}: {
  soc: number | null | undefined;
  batteryCapacityKwh?: number | null;
  recentTrips: VoltflowMateTripRow[];
  reserveSocPercent?: number | null;
}): RangeEstimate {
  const validSoc = validNumber(soc);
  if (validSoc == null) return { estimatedRangeKm: null, consumptionKwh100Km: null };

  const tripAverage = weightedAvgConsumptionKwh100(
    recentTrips.filter((trip) => {
      const consumption = validNumber(trip.avg_consumption_kwh_100km);
      const distance = validNumber(trip.distance_km);
      return (
        consumption != null &&
        consumption >= MIN_FORECAST_CONSUMPTION_KWH_100KM &&
        consumption <= MAX_FORECAST_CONSUMPTION_KWH_100KM &&
        distance != null &&
        distance >= 1 &&
        trip.sample_count >= 3
      );
    }),
  );
  const usableBatteryKwh = resolveUsableBatteryKwh(batteryCapacityKwh, null);
  const parkedOverhead = parkedOverheadConsumptionKwh100(
    recentTrips,
    usableBatteryKwh,
    validSoc,
  );
  const baseConsumption = tripAverage ?? userMedianConsumption(recentTrips);
  const consumptionKwh100Km = clamp(
    baseConsumption + parkedOverhead,
    MIN_FORECAST_CONSUMPTION_KWH_100KM,
    MAX_FORECAST_CONSUMPTION_KWH_100KM,
  );
  if (usableBatteryKwh == null) {
    return { estimatedRangeKm: null, consumptionKwh100Km: null };
  }
  const usableEnergyKwh =
    usableBatteryKwh *
    (Math.max(0, clamp(validSoc, 0, 100) - validReserveSoc(reserveSocPercent)) / 100);

  return {
    estimatedRangeKm: (usableEnergyKwh / consumptionKwh100Km) * 100,
    consumptionKwh100Km,
  };
}

export function estimateConsumptionKwh100Km(
  snapshot: RangeEstimateSnapshot,
  recentTrips: VoltflowMateTripRow[],
  usableBatteryKwh?: number | null,
) {
  const telemetry = snapshot.telemetry;
  const estimates: WeightedConsumption[] = [];
  let reliableCount = 0;

  const currentTripConsumption = validNumber(telemetry.current_trip_consumption_kwh_100km);
  const currentTripDistance = validNumber(telemetry.current_trip_distance_km);
  if (
    currentTripConsumption != null &&
    currentTripConsumption >= MIN_FORECAST_CONSUMPTION_KWH_100KM &&
    currentTripConsumption <= MAX_FORECAST_CONSUMPTION_KWH_100KM
  ) {
    estimates.push({
      value: currentTripConsumption,
      weight: currentTripDistance != null ? clamp(currentTripDistance / 12, 0.25, 1.8) : 0.7,
    });
    reliableCount += 1;
  }

  const tripAverage = weightedAvgConsumptionKwh100(
    recentTrips.filter((trip) => {
      const consumption = validNumber(trip.avg_consumption_kwh_100km);
      const distance = validNumber(trip.distance_km);
      return (
        consumption != null &&
        consumption >= MIN_FORECAST_CONSUMPTION_KWH_100KM &&
        consumption <= MAX_FORECAST_CONSUMPTION_KWH_100KM &&
        distance != null &&
        distance >= 1 &&
        trip.sample_count >= 3
      );
    }),
  );
  if (tripAverage != null) {
    estimates.push({ value: tripAverage, weight: 1.2 });
    reliableCount += 1;
  }

  const energyAverage = averageEnergyConsumption(
    recentTrips.filter((trip) => {
      const distance = validNumber(trip.distance_km);
      return distance != null && distance >= 1;
    }),
  );
  if (energyAverage != null) {
    estimates.push({
      value: energyAverage.value,
      weight: clamp(energyAverage.totalDistanceKm / 20, 0.3, 2.0),
    });
    reliableCount += 1;
  }

  const validUsableBattery = validNumber(usableBatteryKwh);
  const socWindow = measureSocDischargeWindow(recentTrips, telemetry.soc);
  if (
    validUsableBattery != null &&
    validUsableBattery > 0 &&
    socWindow.distanceKm > 0 &&
    socWindow.drivingSocDelta >= MIN_SOC_DISCHARGE_DELTA_PERCENT
  ) {
    const socDrivingConsumption =
      (validUsableBattery * socWindow.drivingSocDelta) / socWindow.distanceKm;
    if (
      socDrivingConsumption >= MIN_FORECAST_CONSUMPTION_KWH_100KM &&
      socDrivingConsumption <= MAX_FORECAST_CONSUMPTION_KWH_100KM
    ) {
      estimates.push({
        value: socDrivingConsumption,
        weight: clamp(socWindow.distanceKm / 20, 0.4, 2.0),
      });
      reliableCount += 1;
    }
  }

  const speedKmh = validNumber(telemetry.speed_kmh);
  const powerKw = validNumber(telemetry.power_kw);
  if (speedKmh != null && speedKmh >= 12 && powerKw != null && powerKw > 0) {
    estimates.push({
      value: clamp((powerKw / speedKmh) * 100, MIN_FORECAST_CONSUMPTION_KWH_100KM, MAX_FORECAST_CONSUMPTION_KWH_100KM),
      weight: speedKmh >= 35 ? 0.9 : 0.45,
    });
  }

  const userDefault = userMedianConsumption(recentTrips);
  const fallbackWeight = reliableCount >= 2 ? 0.15 : reliableCount >= 1 ? 0.35 : 0.8;
  estimates.push({ value: userDefault, weight: fallbackWeight });

  const weightedConsumption =
    estimates.reduce((sum, estimate) => sum + estimate.value * estimate.weight, 0) /
    estimates.reduce((sum, estimate) => sum + estimate.weight, 0);

  const parkedOverhead =
    validUsableBattery != null &&
    validUsableBattery > 0 &&
    socWindow.distanceKm > 0 &&
    socWindow.parkedSocDelta > 0
      ? (validUsableBattery * socWindow.parkedSocDelta) / socWindow.distanceKm
      : 0;

  return clamp(
    weightedConsumption * environmentConsumptionFactor(snapshot) + parkedOverhead,
    MIN_FORECAST_CONSUMPTION_KWH_100KM,
    MAX_FORECAST_CONSUMPTION_KWH_100KM,
  );
}

export function environmentConsumptionFactor(snapshot: RangeEstimateSnapshot) {
  const telemetry = snapshot.telemetry;
  let factor = 1;

  const outsideTemp = validTempNumber(telemetry.outside_temp_c);
  const batteryTemp =
    validTempNumber(telemetry.battery_temp_c) ?? validTempNumber(snapshot.diplus?.avg_battery_temp_c);
  const speedKmh = validNumber(telemetry.speed_kmh);

  if (outsideTemp != null) {
    if (outsideTemp < -10) factor += 0.28;
    else if (outsideTemp < 0) factor += 0.18;
    else if (outsideTemp < 8) factor += 0.08;
    else if (outsideTemp > 30) factor += 0.05;
  }

  if (batteryTemp != null) {
    if (batteryTemp < 5) factor += 0.12;
    else if (batteryTemp < 12) factor += 0.05;
    else if (batteryTemp > 42) factor += 0.04;
  }

  if (speedKmh != null) {
    if (speedKmh > 115) factor += 0.16;
    else if (speedKmh > 95) factor += 0.08;
    else if (speedKmh > 75) factor += 0.03;
  }

  if (snapshot.diplus?.ac_status === 1 || snapshot.diplus?.ac_status === true) {
    factor += outsideTemp != null && (outsideTemp < 8 || outsideTemp > 27) ? 0.08 : 0.03;
  }

  const tirePressures = [
    snapshot.diplus?.tire_press_fl_kpa,
    snapshot.diplus?.tire_press_fr_kpa,
    snapshot.diplus?.tire_press_rl_kpa,
    snapshot.diplus?.tire_press_rr_kpa,
  ]
    .map(validNumber)
    .filter((value): value is number => value != null && value > 100);
  if (tirePressures.length > 0) {
    const avgPressure = tirePressures.reduce((sum, value) => sum + value, 0) / tirePressures.length;
    if (avgPressure < 220) factor += 0.05;
  }

  return clamp(factor, 0.9, 1.45);
}

function averageEnergyConsumption(
  trips: VoltflowMateTripRow[],
): { value: number; totalDistanceKm: number } | null {
  let weightedConsumption = 0;
  let totalDistance = 0;

  for (const trip of trips) {
    const distance = validNumber(trip.distance_km);
    if (distance == null || distance < 1) continue;

    const consumption = tripNetConsumptionKwh100(trip);
    if (consumption == null || consumption <= 0) continue;
    if (
      consumption < MIN_FORECAST_CONSUMPTION_KWH_100KM ||
      consumption > MAX_FORECAST_CONSUMPTION_KWH_100KM
    ) continue;

    weightedConsumption += consumption * distance;
    totalDistance += distance;
  }

  if (totalDistance <= 0) return null;
  return { value: weightedConsumption / totalDistance, totalDistanceKm: totalDistance };
}
