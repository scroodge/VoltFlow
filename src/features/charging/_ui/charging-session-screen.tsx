"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useMemo } from "react";
import { toast } from "sonner";

import { BatteryRing } from "./BatteryRing";
import { ChargingDeltaCard } from "./charging-delta-card";
import { ChargingPowerTemperatureChart } from "./charging-power-temperature-chart";
import { ChargingSessionTariffForm } from "./charging-session-tariff-form";
import { EnergyCorrectionCard } from "./energy-correction-card";
import { ChargingStatsGrid, type ChargingStat } from "./ChargingStatsGrid";
import { sessionStartOdometerKm } from "../_domain/session-start-odometer";
import { CurrencyAmount } from "@/components/currency-amount";
import {
  useChargingDevLiveOverride,
  useChargingDevSource,
} from "@/components/dev/charging-dev-source-context";
import { Button } from "@/components/ui/button";
import {
  capChargeIntervalEndMs,
  costFromGridEnergy,
  deriveChargingState,
  deriveSessionProgressFromSoc,
  energyFromGridKwh,
  energyNeededKwh,
  formatDuration,
  projectSocAtTime,
  secondsUntilTargetSoc,
  splitChargingCostBySchedule,
  type ChargingParams,
  type DerivedChargingState,
} from "../domain";
import { formatCurrencyAmount, type TranslationKey } from "@/lib/i18n";
import { resolveTariffTypeByPower } from "@/lib/charging-tariffs";
import { resolveTariffLocationMatch } from "@/lib/charging-gps-location";
import { isDevAppRoute } from "@/lib/dev/dev-fetch";
import { isDevMockChargingSessionId } from "@/lib/dev/build-mock-charging-session";
import { createClient } from "@/lib/supabase/client";
import { mapChargingSession, mapChargingTariffLocation } from "@/lib/db-map";
import { queryKeys } from "@/lib/query-keys";
import { useChargingSessionLiveSync } from "../_client/use-charging-session-live-sync";
import { useChargingSessionAutoTariff } from "../_client/use-charging-session-auto-tariff";
import { useCarsQuery } from "@/hooks/use-cars-query";
import { useSessionQuery } from "@/hooks/use-session-query";
import { useVoltflowMateLiveQuery } from "@/hooks/use-voltflowmate-live-query";
import { useVoltflowMateChargingSessionSamplesQuery } from "@/hooks/use-voltflowmate-charging-session-samples-query";
import { useTickingClock } from "@/hooks/use-ticking-clock";
import { useTranslation } from "@/hooks/use-translation";
import {
  chargingParamsFromSession,
  deriveChargingSessionLiveBundle,
  resolveChargingEtaPowerKw,
  staticDerivedFromSession,
} from "../domain";
import {
  deriveLiveChargingState,
  findFreshChargingSnapshot,
  gridSidePowerForEta,
  snapshotChargePowerKw,
  snapshotMeasuredChargePowerKw,
} from "../domain";
import { useAppPreferences } from "@/stores/use-app-preferences";
import { useAppPath } from "@/lib/dev/dev-path";
import { formatSocPercent } from "@/lib/format-soc-percent";
import { useChargingUi } from "../_client/use-charging-ui";
import type {
  ChargingProviderType,
  ChargingTariffType,
  VoltflowMateLiveSnapshotRow,
} from "@/types/database";

const toParams = chargingParamsFromSession;

// Keep effect dependencies stable while the live query loads.
const EMPTY_LIVE_SNAPSHOTS: VoltflowMateLiveSnapshotRow[] = [];

const tariffProviderKey = (provider: ChargingProviderType) =>
  `charging.tariff.providers.${provider}` as TranslationKey;

const tariffTypeKey = (tariffType: ChargingTariffType) =>
  `charging.tariff.types.${tariffType}` as TranslationKey;

type ChargingSessionScreenMode = "charging" | "history";

export function ChargingSessionScreen({
  sessionId,
  mode = "charging",
}: {
  sessionId: string;
  mode?: ChargingSessionScreenMode;
}) {
  const qc = useQueryClient();
  const supabase = useMemo(() => createClient(), []);
  const liveDerived = useChargingUi((s) => s.liveDerived);
  const setLiveDerived = useChargingUi((s) => s.setLiveDerived);
  const currency = useAppPreferences((s) => s.currency);
  const defaultPricePerKwh = useAppPreferences((s) => s.defaultPricePerKwh);
  const appPath = useAppPath();
  const { locale, t } = useTranslation();

  const { data: session, error, isLoading } = useSessionQuery(sessionId);
  const { data: carsResult } = useCarsQuery();
  const { data: voltflowMateLive = EMPTY_LIVE_SNAPSHOTS } = useVoltflowMateLiveQuery();
  const devSource = useChargingDevSource();
  const devOverrideActive = devSource?.isOverrideActive ?? false;
  const sessionVehicleId = useMemo(
    () =>
      session
        ? (carsResult?.cars?.find((car) => car.id === session.car_id)
            ?.vehicle_alias ?? null)
        : null,
    [carsResult?.cars, session],
  );
  // Same query key as `ChargingDeltaCard`, so React Query serves both from one request.
  const { data: sessionSamples, isLoading: sessionSamplesLoading } =
    useVoltflowMateChargingSessionSamplesQuery(
      session?.id ?? "",
      sessionVehicleId ?? undefined,
      session?.status,
    );
  const startOdometerKm = useMemo(
    () => sessionStartOdometerKm(sessionSamples ?? []),
    [sessionSamples],
  );

  const clockActive = session?.status === "charging";
  const nowMs = useTickingClock(clockActive);
  const effectiveVoltflowMateLive = useChargingDevLiveOverride(
    voltflowMateLive,
    session,
    nowMs,
  );
  const onLiveDerived = useCallback(
    (derived: ReturnType<typeof staticDerivedFromSession> | null) => {
      setLiveDerived(derived);
    },
    [setLiveDerived],
  );

  useChargingSessionLiveSync({
    session,
    sessionId,
    liveSnapshots: voltflowMateLive,
    enabled: Boolean(session),
    skipPersist: true,
    resolveLiveSnapshots: devSource?.resolveLiveSnapshots,
    onDerived: onLiveDerived,
  });

  const { data: tariffLocations = [] } = useQuery({
    queryKey: queryKeys.tariffLocations,
    queryFn: async () => {
      if (isDevAppRoute()) return [];
      const { data: userData } = await supabase.auth.getUser();
      const user = userData.user;
      if (!user) return [];
      const { data, error } = await supabase
        .from("charging_tariff_locations")
        .select("*")
        .eq("user_id", user.id);
      if (error) throw error;
      return (data ?? []).map((row) =>
        mapChargingTariffLocation(row as Record<string, unknown>),
      );
    },
    enabled: Boolean(session) && !isDevMockChargingSessionId(sessionId),
  });

  const autoTariffGps = useChargingSessionAutoTariff({
    session,
    sessionId,
    liveSnapshots: voltflowMateLive,
    vehicleId: sessionVehicleId,
    enabled: Boolean(session) && !isDevMockChargingSessionId(sessionId),
  });

  useEffect(() => {
    if (isDevAppRoute()) return;

    const channel = supabase
      .channel(`session-live:${sessionId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "charging_sessions",
          filter: `id=eq.${sessionId}`,
        },
        (payload) => {
          const next = payload.new as Record<string, unknown> | null;
          if (!next || typeof next !== "object") return;
          qc.setQueryData(
            queryKeys.session(sessionId),
            mapChargingSession(next),
          );
          qc.invalidateQueries({ queryKey: queryKeys.sessions });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [qc, sessionId, supabase]);

  const derived: DerivedChargingState | null = useMemo(() => {
    if (!session) return null;
    if (session.status === "charging" && liveDerived) return liveDerived;
    if (session.status === "charging" && session.started_at) {
      const startedAtMs = Date.parse(session.started_at);
      return deriveChargingSessionLiveBundle({
        snapshots: effectiveVoltflowMateLive,
        params: toParams(session),
        startedAtMs,
        nowMs,
      }).display;
    }
    return staticDerivedFromSession(session);
  }, [session, liveDerived, nowMs, effectiveVoltflowMateLive]);

  const displayUsesLiveSoc = useMemo(() => {
    if (!session || session.status !== "charging" || !session.started_at)
      return false;
    const params = toParams(session);
    const startedAtMs = Date.parse(session.started_at);
    return (
      deriveLiveChargingState({
        snapshot: findFreshChargingSnapshot(effectiveVoltflowMateLive, nowMs),
        params,
        startedAtMs,
        nowMs,
      }) != null
    );
  }, [session, effectiveVoltflowMateLive, nowMs]);

  const freshChargingSnapshot = useMemo(
    () => findFreshChargingSnapshot(effectiveVoltflowMateLive, nowMs),
    [effectiveVoltflowMateLive, nowMs],
  );
  const liveChargePowerKw = useMemo(
    () => snapshotChargePowerKw(freshChargingSnapshot),
    [freshChargingSnapshot],
  );
  const liveChargeType =
    freshChargingSnapshot?.telemetry?.charge_type?.toUpperCase();
  const displayAcPowerKw =
    session?.status === "charging" && derived
      ? (resolveChargingEtaPowerKw({
          freshLivePowerKw: liveChargePowerKw,
          chargedGridEnergyKwh: derived.chargedEnergyKwh,
          elapsedSeconds: derived.elapsedSeconds,
          socGainPercent: derived.currentPercent - session.start_percent,
          fallbackPowerKw: session.charger_power_kw,
          isDc: session.tariff_type === "fast_dc" || liveChargeType === "DC",
        }) ?? 0)
      : (session?.charger_power_kw ?? 0);
  // Two decimals only when the shown value *is* the measured pack V × I reading (±0.03 kW).
  // A session average or fallback — and the resolver's integer-bucket swap — keep one decimal.
  const measuredLiveChargePowerKw = snapshotMeasuredChargePowerKw(
    freshChargingSnapshot,
    nowMs,
  );
  const displayAcPowerDecimals =
    measuredLiveChargePowerKw != null &&
    displayAcPowerKw === measuredLiveChargePowerKw
      ? 2
      : 1;

  const pctForBar =
    session && derived
      ? derived.currentPercent
      : (session?.current_percent ?? 0);
  const remainingToTargetPercent =
    session && derived
      ? Math.max(0, session.target_percent - derived.currentPercent)
      : 0;

  const stopSession = useCallback(async () => {
    if (!session?.started_at) return;
    if (isDevMockChargingSessionId(sessionId)) {
      toast.message("Dev preview — session not saved");
      return;
    }
    const now = Date.now();
    const params = toParams(session);
    const startedAtMs = Date.parse(session.started_at);
    const liveSnapshots = devSource?.resolveLiveSnapshots
      ? devSource.resolveLiveSnapshots(voltflowMateLive, session, now)
      : voltflowMateLive;
    const d =
      deriveLiveChargingState({
        snapshot: findFreshChargingSnapshot(liveSnapshots, now),
        params,
        startedAtMs,
        nowMs: now,
      }) ?? deriveChargingState(params, startedAtMs, now);

    const weightedPrice = d.weightedPricePerKwh;
    const { error: upErr } = await supabase
      .from("charging_sessions")
      .update({
        current_percent: d.currentPercent,
        charged_energy_kwh: d.chargedEnergyKwh,
        estimated_cost: d.estimatedCost,
        ...(session.tariff_schedule && weightedPrice != null
          ? { price_per_kwh: weightedPrice }
          : {}),
        status: "stopped",
        stopped_at: new Date().toISOString(),
      })
      .eq("id", sessionId);

    if (upErr) {
      toast.error(upErr.message);
      return;
    }

    qc.setQueryData(queryKeys.session(sessionId), {
      ...session,
      current_percent: d.currentPercent,
      charged_energy_kwh: d.chargedEnergyKwh,
      estimated_cost: d.estimatedCost,
      ...(session.tariff_schedule && weightedPrice != null
        ? { price_per_kwh: weightedPrice }
        : {}),
      status: "stopped",
      stopped_at: new Date().toISOString(),
    });
    qc.invalidateQueries({ queryKey: queryKeys.sessions });
    toast.message(t("charging.saved") as string);
  }, [voltflowMateLive, devSource, qc, session, sessionId, supabase, t]);

  const tariffLocationMatch = useMemo(
    () =>
      resolveTariffLocationMatch(autoTariffGps.activeLocation, tariffLocations),
    [autoTariffGps.activeLocation, tariffLocations],
  );
  const powerTariffFallback = resolveTariffTypeByPower(displayAcPowerKw);

  if (isLoading) {
    return (
      <div className="animate-pulse space-y-5 p-4">
        <div className="h-10 w-2/5 rounded-xl bg-white/5" />
        <div className="voltflow-card h-44" />
        <div className="grid grid-cols-2 gap-3">
          <div className="voltflow-card h-[92px]" />
          <div className="voltflow-card h-[92px]" />
          <div className="voltflow-card h-[92px]" />
          <div className="voltflow-card h-[92px]" />
        </div>
        <div className="h-14 rounded-full bg-white/10" />
      </div>
    );
  }

  if (error || !session || !derived) {
    return (
      <div className="flex flex-col gap-6 p-4">
        <p className="text-muted-foreground">{t("charging.unavailable")}</p>
        <Button asChild size="lg" className="min-h-[48px] text-base">
          <Link href={appPath("/dashboard")}>{t("charging.backHome")}</Link>
        </Button>
      </div>
    );
  }

  const charging = session.status === "charging";
  const historyMode = mode === "history";
  const avgPowerKw =
    !charging && derived && derived.elapsedSeconds > 0
      ? (session?.charged_energy_kwh ?? 0) / (derived.elapsedSeconds / 3600)
      : 0;
  const effectivePricePerKwh =
    session.tariff_manual || session.price_per_kwh > 0
      ? session.price_per_kwh
      : defaultPricePerKwh;
  const hasPricing =
    session.tariff_schedule != null ||
    effectivePricePerKwh > 0 ||
    session.tariff_manual;
  const displayCurrentCost = hasPricing ? (
    <CurrencyAmount
      currency={currency}
      value={derived.estimatedCost}
      locale={locale}
    />
  ) : (
    "—"
  );
  const displayFinalCost =
    session.estimated_cost > 0 ? (
      <CurrencyAmount
        currency={currency}
        value={session.estimated_cost}
        locale={locale}
      />
    ) : (
      "—"
    );

  const chargeParams = toParams(session);
  // `displayAcPowerKw` is grid-side, except when it is the measured pack V × I reading, which
  // is battery-side: convert that one so the `× efficiency` below does not apply the loss twice
  // (the ETA was ≈ 2 % (AC) / ≈ 11 % (DC) too long).
  const etaGridPowerKw = gridSidePowerForEta(
    displayAcPowerKw,
    measuredLiveChargePowerKw,
    chargeParams.efficiencyPercent,
  );
  const projectionParams = {
    ...chargeParams,
    chargerPowerKw:
      etaGridPowerKw != null && etaGridPowerKw > 0
        ? etaGridPowerKw * (chargeParams.efficiencyPercent / 100)
        : chargeParams.chargerPowerKw,
  };
  const startedAtMs = session.started_at
    ? Date.parse(session.started_at)
    : null;
  const morningTargetMs = (() => {
    const anchor = new Date(nowMs);
    anchor.setHours(7, 0, 0, 0);
    if (anchor.getTime() <= nowMs) anchor.setDate(anchor.getDate() + 1);
    return anchor.getTime();
  })();
  const projectedSocAtMorning =
    charging && startedAtMs != null
      ? projectSocAtTime(projectionParams, startedAtMs, morningTargetMs)
      : null;
  const secondsToTarget =
    charging && derived.currentPercent != null
      ? secondsUntilTargetSoc(projectionParams, derived.currentPercent)
      : null;
  const estimatedFinishMs =
    secondsToTarget != null && secondsToTarget > 0
      ? nowMs + secondsToTarget * 1000
      : null;
  const costAtFullValue = (() => {
    if (!hasPricing) return null;
    if (session.tariff_schedule && startedAtMs != null) {
      const endMs =
        estimatedFinishMs != null && estimatedFinishMs > startedAtMs
          ? estimatedFinishMs
          : capChargeIntervalEndMs({
              startedAtMs,
              intervalEndMs: nowMs,
              startPercent: session.start_percent,
              targetPercent: 100,
              chargerPowerKw: projectionParams.chargerPowerKw,
              batteryCapacityKwh: session.battery_capacity_kwh,
              achievedPercent: derived.currentPercent,
            });
      const split = splitChargingCostBySchedule({
        schedule: session.tariff_schedule,
        startedAtMs,
        endedAtMs: Math.max(startedAtMs, endMs),
        energyKwh: energyFromGridKwh(
          energyNeededKwh(
            session.battery_capacity_kwh,
            session.start_percent,
            100,
          ),
          session.efficiency_percent,
        ),
      });
      return split.totalCost;
    }
    return costFromGridEnergy(
      energyFromGridKwh(
        energyNeededKwh(
          session.battery_capacity_kwh,
          session.start_percent,
          100,
        ),
        session.efficiency_percent,
      ),
      effectivePricePerKwh,
    );
  })();
  const displayCostAtFull =
    costAtFullValue != null ? (
      <CurrencyAmount
        currency={currency}
        value={costAtFullValue}
        locale={locale}
      />
    ) : (
      "—"
    );

  const localeCode =
    locale === "be" ? "be-BY" : locale === "ru" ? "ru-RU" : "en-US";
  const batteryGainKwh = energyNeededKwh(
    session.battery_capacity_kwh,
    session.start_percent,
    derived.currentPercent,
  );
  const gridEnergyLabel =
    historyMode && session.energy_overridden
      ? (t("charging.energyFromCharger") as string)
      : (t("charging.energyFromChargerEstimate") as string);
  const chargingStats: ChargingStat[] = [
    {
      label: historyMode
        ? (t("history.duration") as string)
        : (t("charging.elapsed") as string),
      value: formatDuration(derived.elapsedSeconds),
    },
    ...(!historyMode
      ? [
          {
            label: t("charging.remaining") as string,
            value:
              charging && secondsToTarget != null
                ? formatDuration(secondsToTarget)
                : "—",
            accent: "cyan" as const,
          },
        ]
      : []),
    {
      label: gridEnergyLabel,
      value: `${derived.chargedEnergyKwh.toFixed(2)} kWh`,
      accent: "green",
    },
    {
      label: t("charging.energyToBatteryEstimate") as string,
      value: `${batteryGainKwh.toFixed(2)} kWh`,
      accent: "green",
    },
    ...(historyMode
      ? [
          {
            label: t("charging.finalCost") as string,
            value: displayFinalCost,
          },
        ]
      : [
          {
            label: t("charging.currentCost") as string,
            value: displayCurrentCost,
          },
          {
            label: t("charging.fullCost") as string,
            value: displayCostAtFull,
          },
        ]),
    {
      label: historyMode
        ? (t("charging.avgPower") as string)
        : (t("charging.acPower") as string),
      value: historyMode
        ? `${avgPowerKw.toFixed(2)} kW`
        : `${displayAcPowerKw.toFixed(displayAcPowerDecimals)} kW`,
      accent: "blue",
    },
    ...(historyMode
      ? [
          {
            label: t("charging.startOdometer") as string,
            value:
              startOdometerKm != null
                ? `${startOdometerKm.toLocaleString(localeCode, { maximumFractionDigits: 0 })} km`
                : sessionSamplesLoading
                  ? "…"
                  : "—",
          },
        ]
      : []),
  ];

  if (!historyMode && charging && estimatedFinishMs != null) {
    chargingStats.push({
      label: t("charging.estimatedFinish") as string,
      value: new Date(estimatedFinishMs).toLocaleTimeString(localeCode, {
        hour: "2-digit",
        minute: "2-digit",
      }),
      accent: "cyan",
    });
  }
  if (!historyMode && charging && projectedSocAtMorning != null) {
    chargingStats.push({
      label: t("charging.projectedAtSeven") as string,
      value: `${projectedSocAtMorning.toFixed(1)}%`,
    });
  }
  if (
    !historyMode &&
    charging &&
    secondsToTarget != null &&
    secondsToTarget > 0
  ) {
    chargingStats.push({
      label: t("charging.secondsToTarget") as string,
      value: formatDuration(secondsToTarget),
    });
  }

  return (
    <div className="flex flex-1 flex-col gap-5 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            {historyMode ? t("history.eyebrow") : t("charging.live")}
          </p>
          <h1 className="mt-1 font-heading text-2xl font-bold tracking-normal text-balance">
            {historyMode ? t("history.detail") : t("charging.session")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {charging && !historyMode
              ? t("charging.updating")
              : historyMode
                ? t("history.subtitle")
                : t("charging.frozen")}
          </p>
        </div>
        <Button
          asChild
          variant="outline"
          size="lg"
          className="min-h-[44px] rounded-full border-border bg-white/[0.03] font-heading text-sm font-bold"
        >
          <Link
            href={appPath(historyMode ? "/history?tab=charging" : "/dashboard")}
          >
            {historyMode
              ? locale === "ru"
                ? "Назад"
                : "Back"
              : t("charging.dashboard")}
          </Link>
        </Button>
      </div>

      <section className="voltflow-card relative px-4 py-5">
        {charging && !historyMode ? (
          <span
            className={
              "absolute right-3 top-3 max-w-[9.5rem] rounded-lg px-2 py-0.5 text-right text-[8px] font-semibold leading-snug tracking-normal " +
              (displayUsesLiveSoc
                ? "text-[var(--voltflow-cyan)]"
                : "text-muted-foreground")
            }
          >
            {displayUsesLiveSoc
              ? (t("charging.socSourceLive") as string)
              : (t("charging.socSourceEstimate") as string)}
          </span>
        ) : null}

        <BatteryRing
          size="compact"
          percent={pctForBar}
          status={`${formatSocPercent(session.start_percent)}% → ${formatSocPercent(session.target_percent)}%`}
          charging={charging && !historyMode}
          className="mx-auto max-w-[132px]"
        />

        <p className="mt-1 text-center text-[11px] text-muted-foreground tabular-nums">
          {t("charging.remainingToTarget", {
            pct: formatSocPercent(remainingToTargetPercent),
          })}
        </p>
      </section>

      <ChargingStatsGrid stats={chargingStats} />

      <section className="voltflow-card space-y-3 p-4">
        <p className="text-sm font-semibold tracking-tight">
          {historyMode
            ? (t("charging.tariff.historyCorrection") as string)
            : (t("charging.tariff.whileCharging") as string)}
        </p>
        {!historyMode && charging && !session.tariff_manual ? (
          <p className="text-muted-foreground text-xs">
            {t("charging.tariff.autoMatchHint") as string}
          </p>
        ) : null}
        {!historyMode && charging && session.tariff_manual ? (
          <p className="text-xs text-amber-200/90">
            {t("charging.tariff.pinnedManual") as string}
          </p>
        ) : null}
        {!historyMode && charging && tariffLocationMatch ? (
          <p className="rounded-xl border border-[var(--voltflow-green)]/30 bg-[var(--voltflow-green)]/10 px-3 py-2 text-xs text-[var(--voltflow-green)]">
            {t("charging.tariff.matchedLocation", {
              name: tariffLocationMatch.preset.name,
              distance: Math.round(tariffLocationMatch.distanceM),
              provider: t(
                tariffProviderKey(tariffLocationMatch.preset.provider_type),
              ) as string,
              tariffType: t(
                tariffTypeKey(tariffLocationMatch.preset.tariff_type),
              ) as string,
            })}
            {autoTariffGps.gpsSource === "browser"
              ? (t("charging.tariff.phoneGpsFallback") as string)
              : ""}
          </p>
        ) : null}
        {!historyMode &&
        charging &&
        !tariffLocationMatch &&
        autoTariffGps.activeLocation ? (
          <p className="text-xs text-muted-foreground">
            {t("charging.tariff.noMatchInRadius", {
              tariffType: t(tariffTypeKey(powerTariffFallback)) as string,
              power: displayAcPowerKw.toFixed(displayAcPowerDecimals),
            })}
          </p>
        ) : null}
        {!historyMode && charging && !autoTariffGps.activeLocation ? (
          <p className="text-xs text-muted-foreground">
            {t("charging.tariff.waitingGps") as string}
          </p>
        ) : null}
        <ChargingSessionTariffForm
          key={`${session.id}:${session.tariff_type}:${session.provider_type}:${session.user_provider_id}:${session.price_per_kwh}:${session.tariff_manual}`}
          session={session}
        />
      </section>

      {historyMode ? (
        <EnergyCorrectionCard session={session} sessionId={sessionId} />
      ) : null}

      <ChargingPowerTemperatureChart
        session={session}
        vehicleId={sessionVehicleId ?? undefined}
      />

      <ChargingDeltaCard
        session={session}
        vehicleId={sessionVehicleId ?? undefined}
      />

      {!historyMode && (
        <div className="mt-auto space-y-3">
          <Button
            type="button"
            size="lg"
            variant="destructive"
            disabled={!charging}
            className="h-14 w-full rounded-full font-heading text-base font-bold tracking-wide"
            onClick={() => void stopSession()}
          >
            {t("charging.stop")}
          </Button>
          {!charging && (
            <p className="text-muted-foreground text-center text-sm">
              {session.status === "completed"
                ? t("charging.complete")
                : t("charging.paused")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
