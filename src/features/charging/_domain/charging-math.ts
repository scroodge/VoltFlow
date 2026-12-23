/**
 * Deterministic charging math from session parameters + wall clock.
 * Rates use charger AC power; battery fill rate follows (P / E_batt) * 100 %/h.
 */

import { splitChargingCostBySchedule } from "./tariff-schedule.ts";
import type {
  SessionTariffSchedule,
  TariffBreakdownItem,
} from "../../../types/database.ts";

export type ChargingParams = {
  startPercent: number;
  targetPercent: number;
  batteryCapacityKwh: number;
  chargerPowerKw: number;
  efficiencyPercent: number;
  pricePerKwh: number;
  /** Immutable snapshot of tariff time windows active when the session was priced. */
  tariffSchedule?: SessionTariffSchedule | null;
  /** Wall-clock session start in ms, required to apply `tariffSchedule`. */
  startedAtMs?: number | null;
};

export const OBSERVED_ETA_MIN_ELAPSED_SECONDS = 15 * 60;
export const OBSERVED_ETA_MIN_SOC_GAIN_PERCENT = 2;

function positiveFinite(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/**
 * Pick the power used for an active-session ETA.
 *
 * Fresh live power best describes the future, especially during DC taper. When it is
 * unavailable, a sufficiently mature session can infer average grid-side power from the
 * same SOC-derived energy already shown by the UI. Early sessions stay on the configured
 * fallback until integer SOC has moved far enough to make that average meaningful.
 */
export function resolveChargingEtaPowerKw({
  freshLivePowerKw,
  chargedGridEnergyKwh,
  elapsedSeconds,
  socGainPercent,
  fallbackPowerKw,
  isDc = false,
}: {
  freshLivePowerKw: number | null | undefined;
  chargedGridEnergyKwh: number;
  elapsedSeconds: number;
  socGainPercent: number;
  fallbackPowerKw: number | null | undefined;
  isDc?: boolean;
}): number | null {
  const livePower = positiveFinite(freshLivePowerKw);
  const canUseObservedAverage =
    Number.isFinite(elapsedSeconds) &&
    elapsedSeconds >= OBSERVED_ETA_MIN_ELAPSED_SECONDS &&
    Number.isFinite(socGainPercent) &&
    socGainPercent >= OBSERVED_ETA_MIN_SOC_GAIN_PERCENT;
  const chargedEnergy = positiveFinite(chargedGridEnergyKwh);
  if (canUseObservedAverage && chargedEnergy != null) {
    const observedAverageKw = chargedEnergy / (elapsedSeconds / 3600);
    const validObservedAverage = positiveFinite(observedAverageKw);
    if (validObservedAverage != null && validObservedAverage <= 350) {
      // Di+ truncates stable AC power to whole kW on some cars. Use the full observed
      // average only when it belongs to the same integer bucket; never graft an unrelated
      // fractional part onto a disagreeing reading. DC and already-decimal live readings
      // stay live because their present value matters more than the session average.
      if (
        livePower != null &&
        !isDc &&
        Number.isInteger(livePower) &&
        Math.floor(validObservedAverage) === Math.floor(livePower)
      ) {
        return validObservedAverage;
      }
      if (livePower != null) return livePower;
      return validObservedAverage;
    }
  }

  return livePower ?? positiveFinite(fallbackPowerKw);
}

/**
 * Grid-side power for an ETA, from a value `resolveChargingEtaPowerKw` returned.
 *
 * Every ETA path assumes **grid-side** power (the charger's nominal power, or an average over
 * the energy drawn from the grid) and converts it into battery power by `× efficiency`. A
 * measured pack V × I reading is already **battery-side**, so passing it through unchanged
 * applies the efficiency twice and stretches the ETA by `1 / efficiency` — ≈ +2 % on AC (98 %),
 * ≈ +11 % on DC (90 %). This divides such a value by the efficiency first, so the existing
 * `× efficiency` lands exactly on the measured battery power.
 *
 * Only a resolved value that *is* the measured reading is converted. A session average, the
 * fallback, or an integer di+ reading is left alone — those were never battery-side. The
 * efficiency must be a real fraction of power (0 < η ≤ 100 %); anything else leaves the value
 * untouched rather than inventing a correction.
 */
export function gridSidePowerForEta(
  resolvedPowerKw: number | null | undefined,
  measuredBatteryPowerKw: number | null | undefined,
  efficiencyPercent: number | null | undefined,
): number | null {
  const resolved = positiveFinite(resolvedPowerKw);
  if (resolved == null) return null;
  const measured = positiveFinite(measuredBatteryPowerKw);
  if (measured == null || resolved !== measured) return resolved;
  if (
    typeof efficiencyPercent !== "number" ||
    !Number.isFinite(efficiencyPercent) ||
    efficiencyPercent <= 0 ||
    efficiencyPercent > 100
  ) {
    return resolved;
  }
  return resolved / (efficiencyPercent / 100);
}

export function percentPerHour(params: ChargingParams): number {
  return (params.chargerPowerKw / params.batteryCapacityKwh) * 100;
}

export function percentPerSecond(params: ChargingParams): number {
  return percentPerHour(params) / 3600;
}

export function energyNeededKwh(
  batteryCapacityKwh: number,
  fromPercent: number,
  toPercent: number,
): number {
  return (batteryCapacityKwh * (toPercent - fromPercent)) / 100;
}

export function availableBatteryKwh(
  batteryCapacityKwh: number | null | undefined,
  socPercent: number,
): number | null {
  if (
    typeof batteryCapacityKwh !== "number" ||
    !Number.isFinite(batteryCapacityKwh) ||
    batteryCapacityKwh <= 0
  ) {
    return null;
  }
  const soc = Math.min(100, Math.max(0, socPercent));
  if (!Number.isFinite(soc)) return null;
  return (batteryCapacityKwh * soc) / 100;
}

export function energyFromGridKwh(
  energyNeededKwh: number,
  efficiencyPercent: number,
): number {
  return energyNeededKwh / (efficiencyPercent / 100);
}

export function chargingHoursFromEnergy(
  energyFromGridKwh: number,
  chargerPowerKw: number,
): number {
  return energyFromGridKwh / chargerPowerKw;
}

export function cappedPositivePowerKw(powerKw: number, capKw: number) {
  return Math.max(1, Math.min(powerKw, capKw));
}

/** Dashboard projection to 100%, including the deliberately simplified DC taper bands. */
export function chargingSecondsToFull({
  batteryCapacityKwh,
  currentPercent,
  efficiencyPercent,
  powerKw,
  tariffType,
}: {
  batteryCapacityKwh: number;
  currentPercent: number;
  efficiencyPercent: number;
  powerKw: number;
  tariffType: "home" | "commercial_ac" | "fast_dc";
}): number {
  if (tariffType !== "fast_dc") {
    return (
      chargingHoursFromEnergy(
        energyFromGridKwh(
          energyNeededKwh(batteryCapacityKwh, currentPercent, 100),
          efficiencyPercent,
        ),
        powerKw,
      ) * 3600
    );
  }

  const bands = [
    { toPercent: 70, powerKw },
    { toPercent: 90, powerKw: cappedPositivePowerKw(powerKw, 45) },
    { toPercent: 95, powerKw: cappedPositivePowerKw(powerKw, 25) },
    { toPercent: 100, powerKw: cappedPositivePowerKw(powerKw, 15) },
  ];
  let fromPercent = currentPercent;
  let seconds = 0;
  for (const band of bands) {
    if (fromPercent >= band.toPercent) continue;
    const segmentEnergyKwh = energyFromGridKwh(
      energyNeededKwh(batteryCapacityKwh, fromPercent, band.toPercent),
      efficiencyPercent,
    );
    seconds += chargingHoursFromEnergy(segmentEnergyKwh, band.powerKw) * 3600;
    fromPercent = band.toPercent;
  }
  return seconds;
}

export function activeChargingTimeLeftSeconds({
  batteryCapacityKwh,
  currentPercent,
  efficiencyPercent,
  powerKw,
  fallbackSeconds,
}: {
  batteryCapacityKwh: number;
  currentPercent: number;
  efficiencyPercent: number;
  powerKw: number | null;
  fallbackSeconds: number;
}): number {
  if (powerKw == null) return fallbackSeconds;
  const remainingGridEnergyKwh = energyFromGridKwh(
    energyNeededKwh(batteryCapacityKwh, currentPercent, 100),
    efficiencyPercent,
  );
  return chargingHoursFromEnergy(remainingGridEnergyKwh, powerKw) * 3600;
}

export function costFromGridEnergy(
  energyFromGridKwh: number,
  pricePerKwh: number,
): number {
  return energyFromGridKwh * pricePerKwh;
}

export function chargedEnergyPerSecond(chargerPowerKw: number): number {
  return chargerPowerKw / 3600;
}

export function costPerSecond(
  pricePerKwh: number,
  chargerPowerKw: number,
): number {
  return (pricePerKwh * chargerPowerKw) / 3600;
}

export type DerivedChargingState = {
  currentPercent: number;
  chargedEnergyKwh: number;
  estimatedCost: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  isComplete: boolean;
  /** Effective weighted-average price used for `estimatedCost` (schedule-aware). */
  weightedPricePerKwh?: number;
  /** Per-window energy/cost rows when a tariff schedule split this interval. */
  tariffBreakdown?: TariffBreakdownItem[];
  chargedEnergySource?: "bms" | "estimate";
};

export type ScheduleCostResult = {
  estimatedCost: number;
  weightedPricePerKwh: number;
  breakdown?: TariffBreakdownItem[];
};

function validTimeMs(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Cost for `energyKwh` delivered over `[startedAtMs, endedAtMs]`. A schedule snapshot
 * splits the energy by time across its windows (base price outside them); without a
 * snapshot the historical flat `pricePerKwh` formula applies.
 */
export function scheduleAwareCost({
  energyKwh,
  pricePerKwh,
  tariffSchedule,
  startedAtMs,
  endedAtMs,
}: {
  energyKwh: number;
  pricePerKwh: number;
  tariffSchedule?: SessionTariffSchedule | null;
  startedAtMs?: number | null;
  endedAtMs?: number | null;
}): ScheduleCostResult {
  const energy = Number.isFinite(energyKwh) && energyKwh > 0 ? energyKwh : 0;
  if (
    tariffSchedule &&
    validTimeMs(startedAtMs) &&
    validTimeMs(endedAtMs) &&
    endedAtMs > startedAtMs
  ) {
    const split = splitChargingCostBySchedule({
      schedule: tariffSchedule,
      startedAtMs,
      endedAtMs,
      energyKwh: energy,
    });
    return {
      estimatedCost: split.totalCost,
      weightedPricePerKwh: split.weightedPricePerKwh,
      breakdown: split.items,
    };
  }
  const price = Number.isFinite(pricePerKwh) && pricePerKwh >= 0 ? pricePerKwh : 0;
  return {
    estimatedCost: costFromGridEnergy(energy, price),
    weightedPricePerKwh: price,
  };
}

/** End of the charged interval when measured progress reaches the target SOC. */
function targetReachedEndMs(
  params: ChargingParams,
  startedAtMs: number,
  observedAtMs: number,
): number {
  const rate = percentPerSecond(params);
  if (!(rate > 0)) return observedAtMs;
  const secondsToTarget = Math.max(
    0,
    (params.targetPercent - params.startPercent) / rate,
  );
  return Math.min(observedAtMs, startedAtMs + secondsToTarget * 1000);
}

/** Final session progress from a measured SOC (live/telemetry), not wall-clock math. */
export function deriveSessionProgressFromSoc(
  params: ChargingParams,
  soc: number,
  options?: { endedAtMs?: number | null },
): Pick<
  DerivedChargingState,
  | "currentPercent"
  | "chargedEnergyKwh"
  | "estimatedCost"
  | "weightedPricePerKwh"
  | "tariffBreakdown"
> {
  const currentPercent = Math.min(
    params.targetPercent,
    Math.max(params.startPercent, soc),
  );
  const batteryEnergyKwh = energyNeededKwh(
    params.batteryCapacityKwh,
    params.startPercent,
    currentPercent,
  );
  const chargedEnergyKwh = energyFromGridKwh(
    batteryEnergyKwh,
    params.efficiencyPercent,
  );
  const startedAtMs = params.startedAtMs;
  const observedEndMs = validTimeMs(options?.endedAtMs) ? options!.endedAtMs! : null;
  let endedAtMs = observedEndMs;
  if (validTimeMs(startedAtMs)) {
    const rate = percentPerSecond(params);
    if (currentPercent + 1e-9 >= params.targetPercent) {
      const observed =
        observedEndMs != null
          ? observedEndMs
          : rate > 0
            ? startedAtMs +
              ((params.targetPercent - params.startPercent) / rate) * 1000
            : startedAtMs;
      endedAtMs = targetReachedEndMs(params, startedAtMs, observed);
    } else if (observedEndMs == null) {
      // No observation time: derive the charged interval from the SOC gain at the
      // configured charger rate (same rate deriveChargingState projects with).
      endedAtMs =
        rate > 0
          ? startedAtMs +
            ((currentPercent - params.startPercent) / rate) * 1000
          : startedAtMs;
    }
  }
  const cost = scheduleAwareCost({
    energyKwh: chargedEnergyKwh,
    pricePerKwh: params.pricePerKwh,
    tariffSchedule: params.tariffSchedule,
    startedAtMs,
    endedAtMs,
  });
  return {
    currentPercent,
    chargedEnergyKwh,
    estimatedCost: cost.estimatedCost,
    weightedPricePerKwh: cost.weightedPricePerKwh,
    tariffBreakdown: cost.breakdown,
  };
}

export function deriveChargingState(
  params: ChargingParams,
  startedAtMs: number,
  nowMs: number,
): DerivedChargingState {
  const rate = percentPerSecond(params);
  const elapsedSeconds = Math.max(0, (nowMs - startedAtMs) / 1000);
  const rawPercent = params.startPercent + rate * elapsedSeconds;
  const isComplete = rawPercent >= params.targetPercent;
  const currentPercent = isComplete
    ? params.targetPercent
    : Math.min(params.targetPercent, rawPercent);

  const activeSeconds = isComplete
    ? (params.targetPercent - params.startPercent) / rate
    : elapsedSeconds;

  const chargedEnergyKwh = (params.chargerPowerKw * activeSeconds) / 3600;
  const cost = scheduleAwareCost({
    energyKwh: chargedEnergyKwh,
    pricePerKwh: params.pricePerKwh,
    tariffSchedule: params.tariffSchedule,
    startedAtMs: validTimeMs(params.startedAtMs) ? params.startedAtMs : startedAtMs,
    endedAtMs: startedAtMs + activeSeconds * 1000,
  });
  const estimatedCost = cost.estimatedCost;

  const remainingPercent = Math.max(0, params.targetPercent - currentPercent);
  const remainingSeconds =
    rate > 0 ? remainingPercent / rate : Number.POSITIVE_INFINITY;

  return {
    currentPercent,
    chargedEnergyKwh,
    estimatedCost,
    weightedPricePerKwh: cost.weightedPricePerKwh,
    tariffBreakdown: cost.breakdown,
    elapsedSeconds: activeSeconds,
    remainingSeconds: Number.isFinite(remainingSeconds) ? remainingSeconds : 0,
    isComplete,
  };
}

/**
 * Clamp a wall-clock-math state so `currentPercent` can never run ahead of reality.
 *
 * `deriveChargingState` projects SOC from `startPercent` across the *full* elapsed time at
 * the assumed charger rate, bounded only by `targetPercent`. When a session stays open after
 * charging actually ended (finish not yet detected), that projection runs away — observed on
 * car `way`: 77.9% persisted while the BMS read 64% (AGENTS.md §finish-detection 2026-06-30).
 *
 * The ceiling is the most recent *real* SOC reading plus a time-bounded bridge
 * (`latestSoc + rate × secondsSinceLatestSoc`): math may fill the gap between SOC samples,
 * but re-anchors to the last reading each time, so a frozen SOC can never be outrun. When the
 * state exceeds the ceiling, energy/cost are rebuilt from the clamped SOC and `isComplete`
 * recomputed. No-op when `latestSoc` is null (no SOC ever seen — nothing to anchor to) or the
 * state is already at/below the ceiling.
 */
export function clampDerivedToSocCeiling(
  state: DerivedChargingState,
  params: ChargingParams,
  latestSoc: number | null,
  secondsSinceLatestSoc: number,
  options?: { nowMs?: number | null },
): DerivedChargingState {
  if (latestSoc == null) return state;
  const rate = percentPerSecond(params);
  const bridge = rate > 0 ? rate * Math.max(0, secondsSinceLatestSoc) : 0;
  const ceiling = Math.min(params.targetPercent, latestSoc + bridge);
  if (state.currentPercent <= ceiling) return state;
  const progress = deriveSessionProgressFromSoc(params, ceiling, {
    endedAtMs: options?.nowMs,
  });
  return {
    ...state,
    currentPercent: progress.currentPercent,
    chargedEnergyKwh: progress.chargedEnergyKwh,
    estimatedCost: progress.estimatedCost,
    weightedPricePerKwh: progress.weightedPricePerKwh,
    tariffBreakdown: progress.tariffBreakdown,
    isComplete: progress.currentPercent >= params.targetPercent,
  };
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "—";
  const s = Math.floor(totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

/** Project SOC at a future wall-clock time from charging params. */
export function projectSocAtTime(
  params: ChargingParams,
  startedAtMs: number,
  targetMs: number,
): number | null {
  const rate = percentPerSecond(params);
  if (rate <= 0) return null;
  const elapsedSeconds = Math.max(0, (targetMs - startedAtMs) / 1000);
  const projected = params.startPercent + rate * elapsedSeconds;
  return Math.min(params.targetPercent, projected);
}

/** Seconds until target SOC from current percent (or session start if lower). */
export function secondsUntilTargetSoc(
  params: ChargingParams,
  currentPercent: number,
): number | null {
  const rate = percentPerSecond(params);
  if (rate <= 0) return null;
  const remaining = params.targetPercent - currentPercent;
  if (remaining <= 0) return 0;
  return remaining / rate;
}
