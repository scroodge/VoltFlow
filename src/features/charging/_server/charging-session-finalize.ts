import type { SupabaseClient } from "@supabase/supabase-js";

import { deriveChargingState, deriveSessionProgressFromSoc } from "@/features/charging/domain";
import { chargingParamsFromSession } from "@/features/charging/domain";
import { isFreshLiveSnapshot, snapshotSoc } from "@/features/charging/domain";
import { finiteTelemetryNumber } from "@/features/charging/domain";
import type { VoltflowMateLiveSnapshotRow, ChargingSessionRow } from "@/types/database";

export type StopSessionProgressSource = "live" | "telemetry" | "math";

export type StopSessionProgress = {
  currentPercent: number;
  chargedEnergyKwh: number;
  estimatedCost: number;
  /** Weighted-average price actually applied by the schedule split. */
  weightedPricePerKwh: number;
  source: StopSessionProgressSource;
};

function socFromTelemetryJson(telemetry: { soc?: unknown } | null | undefined) {
  const soc = finiteTelemetryNumber(telemetry?.soc);
  return soc != null && soc >= 0 && soc <= 100 ? soc : null;
}

function withSource(
  progress: {
    currentPercent: number;
    chargedEnergyKwh: number;
    estimatedCost: number;
    weightedPricePerKwh?: number;
  },
  source: StopSessionProgressSource,
  fallbackPrice: number,
): StopSessionProgress {
  return {
    ...progress,
    weightedPricePerKwh: progress.weightedPricePerKwh ?? fallbackPrice,
    source,
  };
}

export async function resolveStopProgressForSession(
  supabase: SupabaseClient,
  userId: string,
  session: ChargingSessionRow,
  nowMs: number = Date.now(),
): Promise<StopSessionProgress> {
  const params = chargingParamsFromSession(session);
  const startedAtMs = session.started_at ? Date.parse(session.started_at) : nowMs;
  const mathState = deriveChargingState(params, startedAtMs, nowMs);

  const { data: car } = await supabase
    .from("cars")
    .select("vehicle_alias")
    .eq("id", session.car_id)
    .eq("user_id", userId)
    .maybeSingle();

  const vehicleId = (car?.vehicle_alias as string | null | undefined)?.trim();
  if (!vehicleId) {
    return withSource(mathState, "math", params.pricePerKwh);
  }

  const { data: live } = await supabase
    .from("bydmate_live_snapshots")
    .select("device_time, received_at, telemetry, vehicle_id")
    .eq("user_id", userId)
    .eq("vehicle_id", vehicleId)
    .maybeSingle();

  const liveRow = live as VoltflowMateLiveSnapshotRow | null;
  if (liveRow && isFreshLiveSnapshot(liveRow, nowMs)) {
    const liveSoc = snapshotSoc(liveRow);
    if (liveSoc != null) {
      return withSource(
        deriveSessionProgressFromSoc(params, liveSoc, { endedAtMs: nowMs }),
        "live",
        params.pricePerKwh,
      );
    }
  }

  if (session.started_at) {
    const { data: sample } = await supabase
      .from("bydmate_telemetry_samples")
      .select("telemetry")
      .eq("user_id", userId)
      .eq("vehicle_id", vehicleId)
      .gte("device_time", session.started_at)
      .order("device_time", { ascending: false })
      .limit(1)
      .maybeSingle();

    const telemetrySoc = socFromTelemetryJson(
      sample?.telemetry as { soc?: unknown } | null | undefined,
    );
    if (telemetrySoc != null) {
      return withSource(
        deriveSessionProgressFromSoc(params, telemetrySoc, { endedAtMs: nowMs }),
        "telemetry",
        params.pricePerKwh,
      );
    }
  }

  return withSource(mathState, "math", params.pricePerKwh);
}
