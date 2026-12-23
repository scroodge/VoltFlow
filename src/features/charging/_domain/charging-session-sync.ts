/**
 * Live vs wall-clock charging state for active sessions.
 * See AGENTS.md (Active charging session sync) and SKILLS.md (Charging Skill).
 */
import {
  clampDerivedToSocCeiling,
  deriveChargingState,
  type ChargingParams,
  type DerivedChargingState,
} from "./charging-math.ts";
import {
  deriveLiveChargingState,
  findFreshChargingSnapshot,
  findFreshSocSnapshot,
  latestSnapshotSocReading,
} from "./charging-live.ts";
import type { VoltflowMateLiveSnapshotRow, ChargingSessionRow } from "@/types/database";

export function chargingParamsFromSession(row: ChargingSessionRow): ChargingParams {
  return {
    startPercent: row.start_percent,
    targetPercent: row.target_percent,
    batteryCapacityKwh: row.battery_capacity_kwh,
    chargerPowerKw: row.charger_power_kw,
    efficiencyPercent: row.efficiency_percent,
    pricePerKwh: row.price_per_kwh,
    tariffSchedule: row.tariff_schedule ?? null,
    startedAtMs: row.started_at ? Date.parse(row.started_at) : null,
  };
}

export function filterLiveSnapshotsForVehicle(
  snapshots: VoltflowMateLiveSnapshotRow[],
  vehicleId: string | null | undefined,
): VoltflowMateLiveSnapshotRow[] {
  if (!vehicleId) return snapshots;
  const scoped = snapshots.filter((row) => row.vehicle_id === vehicleId);
  return scoped.length > 0 ? scoped : snapshots;
}

export type ChargingSessionCompletionSource = "live" | "math" | null;

export type ChargingSessionLiveBundle = {
  display: DerivedChargingState;
  liveChargingState: DerivedChargingState | null;
  liveCompletionState: DerivedChargingState | null;
  mathState: DerivedChargingState;
  hasFreshLiveSocSource: boolean;
  /** Live SOC at target, or wall-clock math at target when Mate is stale/offline. */
  completionState: DerivedChargingState | null;
  completionSource: ChargingSessionCompletionSource;
  /** Progress written to charging_sessions (prefers live, falls back to math). */
  stateToPersist: DerivedChargingState;
};

export function deriveChargingSessionLiveBundle({
  snapshots,
  params,
  startedAtMs,
  nowMs,
}: {
  snapshots: VoltflowMateLiveSnapshotRow[];
  params: ChargingParams;
  startedAtMs: number;
  nowMs: number;
}): ChargingSessionLiveBundle {
  const hasFreshLiveSocSource = findFreshSocSnapshot(snapshots, nowMs) != null;
  const liveChargingState = deriveLiveChargingState({
    snapshot: findFreshChargingSnapshot(snapshots, nowMs),
    params,
    startedAtMs,
    nowMs,
  });
  const liveCompletionState = hasFreshLiveSocSource
    ? deriveLiveChargingState({
        snapshot: findFreshSocSnapshot(snapshots, nowMs),
        params,
        startedAtMs,
        nowMs,
        requireCharging: false,
      })
    : null;
  // Wall-clock math, clamped so it can't project past the last real SOC reading (+ a
  // time-bounded bridge). Without this, an open session whose finish wasn't detected
  // inflates current_percent toward target while the true SOC is frozen.
  const latestSoc = latestSnapshotSocReading(snapshots);
  const mathState = clampDerivedToSocCeiling(
    deriveChargingState(params, startedAtMs, nowMs),
    params,
    latestSoc?.soc ?? null,
    latestSoc ? (nowMs - latestSoc.receivedMs) / 1000 : 0,
    { nowMs },
  );
  const display = liveChargingState ?? liveCompletionState ?? mathState;
  const liveComplete =
    hasFreshLiveSocSource && liveCompletionState?.isComplete === true;
  const mathComplete = !hasFreshLiveSocSource && mathState.isComplete;
  const completionState = liveComplete
    ? liveCompletionState
    : mathComplete
      ? mathState
      : null;
  const completionSource: ChargingSessionCompletionSource = liveComplete
    ? "live"
    : mathComplete
      ? "math"
      : null;
  const stateToPersist = liveChargingState ?? liveCompletionState ?? mathState;

  return {
    display,
    liveChargingState,
    liveCompletionState,
    mathState,
    hasFreshLiveSocSource,
    completionState,
    completionSource,
    stateToPersist,
  };
}
/** Fresh Mate SOC/energy always wins over wall-clock math for persist. */
export function resolveStateToPersist(bundle: ChargingSessionLiveBundle): DerivedChargingState {
  if (bundle.hasFreshLiveSocSource) {
    return (
      bundle.liveChargingState ??
      bundle.liveCompletionState ??
      bundle.stateToPersist
    );
  }
  return bundle.stateToPersist;
}

export function staticDerivedFromSession(
  session: ChargingSessionRow,
): DerivedChargingState {
  const startedMs = session.started_at ? Date.parse(session.started_at) : null;
  const stoppedMs = session.stopped_at ? Date.parse(session.stopped_at) : null;
  const elapsedSeconds =
    startedMs != null && stoppedMs != null ? (stoppedMs - startedMs) / 1000 : 0;

  return {
    currentPercent: session.current_percent,
    chargedEnergyKwh: session.charged_energy_kwh,
    estimatedCost: session.estimated_cost,
    elapsedSeconds,
    remainingSeconds: 0,
    isComplete: session.status === "completed",
  };
}
