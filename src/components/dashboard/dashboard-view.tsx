"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { track } from "@vercel/analytics";
import Image from "next/image";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FormEvent, ReactNode, RefObject } from "react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { Info, Zap } from "lucide-react";

import {
  startChargingSession,
  stopChargingSession,
  type updateChargingSessionTariff,
} from "@/features/charging/actions";
import { BrandBadge } from "@/components/brand/BrandBadge";
import { ChargingBolt } from "@/components/brand/ChargingBolt";
import { LogoFull } from "@/components/brand/LogoFull";
import {
  CurrencyAmount,
  currencyTextWithIcon,
} from "@/components/currency-amount";
import { PremiumBadge } from "@/components/premium/premium-badge";
import { DemoWatermark } from "@/components/demo/demo-watermark";
import {
  useDashboardDevSnapshot,
  useDashboardDevSnapshotOverride,
} from "@/components/dev/dashboard-dev-snapshot-context";
import type { DashboardBootstrapData } from "@/components/dashboard/dashboard-bootstrap-types";
import {
  BatteryRing,
  ChargingActionButton,
  ChargingSessionTariffForm,
} from "@/features/charging/ui";
import { MetricExplainerSheet } from "@/components/vehicle/metric-explainer-sheet";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useVoltflowMateLiveQuery } from "@/hooks/use-voltflowmate-live-query";
import {
  useVoltflowMateTripRealtimeInvalidation,
  useLatestVoltflowMateTripsQuery,
} from "@/hooks/use-voltflowmate-trips-query";
import { useCarsQuery } from "@/hooks/use-cars-query";
import { useVehicleConnection } from "@/hooks/use-vehicle-connection";
import {
  useUserProvidersQuery,
  useUserProviderMap,
} from "@/hooks/use-user-providers-query";
import { usePageVisible } from "@/hooks/use-page-visible";
import {
  chargingSessionsRefetchInterval,
  fetchSessions,
} from "@/hooks/use-sessions-query";
import { useTickingClock } from "@/hooks/use-ticking-clock";
import { useTranslation } from "@/hooks/use-translation";
import { useLongPress } from "@/hooks/use-long-press";
import {
  availableBatteryKwh,
  capChargeIntervalEndMs,
  chargingSecondsToFull,
  activeChargingTimeLeftSeconds,
  costFromGridEnergy,
  energyFromGridKwh,
  energyNeededKwh,
  formatChargingEndTime,
  formatDuration,
  gridSidePowerForEta,
  resolveChargingEtaPowerKw,
  snapshotChargePowerKw,
  snapshotMeasuredChargePowerKw,
  splitChargingCostBySchedule,
  type QuickSessionField,
  type QuickSessionFieldErrors,
  validateQuickSessionInput,
} from "@/features/charging/domain";
import { useVehicleRangeEstimate } from "@/hooks/use-vehicle-range-estimate";
import { useRangeTrustQuery } from "@/hooks/use-range-trust-query";
import { useCarPromiseEnabled } from "@/hooks/use-car-promise-enabled";
import { correctCarPromise } from "@/lib/voltflowmate/range-trust-factor";
import { useVehicleLastKnownLocation } from "@/hooks/use-vehicle-last-known-location";
import { resolveTariffLocationMatch } from "@/lib/charging-gps-location";
import {
  chargingParamsFromSession,
  deriveChargingSessionLiveBundle,
  deriveSessionProgressFromSoc,
  filterLiveSnapshotsForVehicle,
} from "@/features/charging/domain";
import {
  resolveDisplayChargePowerKw,
  snapshotSoc,
  isFrozenLiveChargeReading,
} from "@/features/charging/domain";
import { mapChargingTariffLocation } from "@/lib/db-map";
import { isDevAppRoute } from "@/lib/dev/dev-fetch";
import { useAppPath } from "@/lib/dev/dev-path";
import { useVoltflowMateRecentChargeSamplesQuery } from "@/hooks/use-voltflowmate-recent-charge-samples-query";
import {
  currencySymbols,
  formatCurrencyAmount,
  type Currency,
  type Locale,
  type TranslationKey,
} from "@/lib/i18n";
import { parseDecimalInput } from "@/lib/number-input";
import {
  PROVIDER_LABELS,
  resolveTariffPrice,
  resolveTariffTypeByPower,
} from "@/lib/charging-tariffs";
import {
  ensureNotificationsPermission,
  ensurePushSubscription,
} from "@/lib/push/client";
import { queryKeys } from "@/lib/query-keys";
import { rangeReserveSteps } from "@/lib/range-reserve";
import { createClient } from "@/lib/supabase/client";
import { formatTimeAgo } from "@/lib/time-ago";
import { isIos, noopSubscribe } from "@/lib/pwa";
import { buildWalkingDirectionsUrl } from "@/lib/vehicle-navigation-link";
import { vehicleReadyDurationBucket } from "@/lib/vehicle-ready-metrics";
import { cn } from "@/lib/utils";
import { formatSocPercent } from "@/lib/format-soc-percent";
import { computeHeroDriveMetrics } from "@/lib/voltflowmate/hero-drive-metrics";
import {
  explainActiveChargeCost,
  explainActiveChargeTime,
  explainAiRange,
  explainParkChargeCost,
  explainParkChargeEnergy,
  explainParkChargeTime,
  type MetricExplanation,
} from "@/lib/voltflowmate/metric-explain";
import {
  canStartChargingSession,
  dashboardVehicleStatusLabelKey,
  dashboardStatusBadgeClass as statusBadgeClass,
  deriveDashboardVehicleMode,
  isChargingTelemetry,
  isFreshLiveSnapshot,
  resolveLiveSnapshotForVehicle,
  showsAutoChargeHint,
} from "@/lib/vehicle-live-mode";
import { useAppPreferences } from "@/stores/use-app-preferences";
import type {
  VoltflowMateLiveSnapshotRow,
  VoltflowMateTripRow,
  Car,
  ChargingProviderType,
  ChargingSessionRow,
  ChargingTariffType,
} from "@/types/database";

const CHARGE_TYPE_OPTIONS: {
  value: ChargingTariffType;
  labelKey: TranslationKey;
}[] = [
  { value: "home", labelKey: "dashboard.estimateTypeHome" },
  { value: "commercial_ac", labelKey: "dashboard.estimateTypeAc" },
  { value: "fast_dc", labelKey: "dashboard.estimateTypeDc" },
];

// "custom" (manual price, no picked provider) is the only non-stored option —
// every named provider (including Home) is a `user_providers` row now, seeded
// on signup so it's always at least present as Home. See useSeedDefaultUserProviders.
const CUSTOM_PROVIDER_OPTION: { value: ChargingProviderType; label: string } = {
  value: "custom",
  label: PROVIDER_LABELS.custom,
};

function quickSessionServerErrorKey(error: string): TranslationKey {
  switch (error) {
    case "unauthorized":
      return "dashboard.sessionUnauthorized";
    case "car_not_found":
      return "dashboard.sessionCarUnavailable";
    case "invalid_input":
    case "target_not_above_start":
    case "session_create_failed":
    default:
      return "dashboard.sessionSaveError";
  }
}

const CAR_IMAGE_BY_GENERATION = {
  gen1_2024: "/images/cars/yuan-up.png",
  gen2_2025: "/images/cars/yuan-up.png",
} as const;

const DashboardDeferredSummaries = dynamic(() =>
  import("./dashboard-deferred-summaries").then(
    (module) => module.DashboardDeferredSummaries,
  ),
);

function defaultEstimatePowerKw(
  type: ChargingTariffType,
  homePowerKw?: number | null,
) {
  if (type === "fast_dc") return 65;
  if (type === "commercial_ac") return 7;
  // Home charging defaults to the user's per-car configured charger power.
  return typeof homePowerKw === "number" && homePowerKw > 0 ? homePowerKw : 4.4;
}

function liveStartPercent(
  snapshot: VoltflowMateLiveSnapshotRow | null | undefined,
) {
  const soc = snapshotSoc(snapshot);
  if (soc == null || soc >= 100) return null;
  return formatSocPercent(soc);
}

function fmt(value: number | null | undefined, digits = 0) {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toFixed(digits)
    : "—";
}

function withResultDisplay(
  explanation: MetricExplanation,
  displayValue: string,
): MetricExplanation {
  return {
    ...explanation,
    rows: explanation.rows.map((item) =>
      item.kind === "result" ? { ...item, displayValue } : item,
    ),
  };
}

function drivingStatsFromLive(
  snapshot: VoltflowMateLiveSnapshotRow | null,
  trip: VoltflowMateTripRow | null,
) {
  const telemetry = snapshot?.telemetry;
  const ongoingTrip = trip && !trip.ended_at ? trip : null;

  return {
    avgSpeedKmh: ongoingTrip?.avg_speed_kmh ?? telemetry?.speed_kmh ?? null,
    consumptionKwh100:
      telemetry?.current_trip_consumption_kwh_100km ??
      ongoingTrip?.avg_consumption_kwh_100km ??
      null,
    distanceKm:
      telemetry?.current_trip_distance_km ?? ongoingTrip?.distance_km ?? null,
    regenKwh: trip?.regen_energy_kwh ?? ongoingTrip?.regen_energy_kwh ?? null,
  };
}

function DashboardStatTile({
  label,
  value,
  explanation,
  onExplain,
  onClick,
  dialogLabel,
  buttonRef,
}: {
  label: string;
  value: ReactNode;
  explanation?: MetricExplanation;
  onExplain?: (explanation: MetricExplanation) => void;
  onClick?: () => void;
  dialogLabel?: string;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const longPressProps = useLongPress(() => {
    if (explanation) onExplain?.(explanation);
  }, onClick);
  const content = (
    <>
      {explanation ? (
        <Info
          className="absolute right-2.5 top-2.5 size-3.5 opacity-60"
          aria-hidden
        />
      ) : null}
      <p className="break-words pr-5 text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground min-[400px]:text-xs min-[400px]:tracking-[0.08em]">
        {label}
      </p>
      <p className="flex min-w-0 items-center font-heading text-sm font-bold tabular-nums min-[400px]:text-base">
        {value}
      </p>
    </>
  );
  const className =
    "relative grid min-h-[84px] w-full min-w-0 grid-rows-[auto_1fr] rounded-xl border border-border bg-white/[0.03] p-2.5 text-left";
  return onClick || explanation ? (
    <button
      ref={buttonRef}
      type="button"
      className={cn(
        className,
        onClick && "cursor-pointer hover:border-primary/50 hover:bg-primary/5",
      )}
      aria-label={onClick ? (dialogLabel ?? label) : undefined}
      aria-haspopup={dialogLabel ? "dialog" : undefined}
      {...(explanation ? longPressProps : { onClick })}
    >
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  );
}

function DashboardChargingProgressTile({
  endsAt,
  endsAtLabel,
  timeLeft,
  timeLeftLabel,
  timeExplanation,
  onExplain,
}: {
  endsAt: string;
  endsAtLabel: string;
  timeLeft: string;
  timeLeftLabel: string;
  timeExplanation?: MetricExplanation;
  onExplain?: (explanation: MetricExplanation) => void;
}) {
  const timePress = useLongPress(() => {
    if (timeExplanation) onExplain?.(timeExplanation);
  });
  return (
    <div className="min-w-0 rounded-xl border border-border bg-white/[0.03] p-2.5">
      <button
        type="button"
        className="relative block min-h-11 w-full text-left"
        {...timePress}
      >
        {timeExplanation ? (
          <Info
            className="absolute right-0 top-0 size-3.5 opacity-60"
            aria-hidden
          />
        ) : null}
        <span className="block break-words pr-5 text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground min-[400px]:text-xs min-[400px]:tracking-[0.08em]">
          {timeLeftLabel}
        </span>
        <span className="mt-1 block truncate font-heading text-sm font-bold tabular-nums min-[400px]:text-base">
          {timeLeft}
        </span>
      </button>
      <div className="mt-1 block min-h-11 w-full text-left">
        <span className="block break-words text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground min-[400px]:text-xs min-[400px]:tracking-[0.08em]">
          {endsAtLabel}
        </span>
        <span className="mt-1 block text-xs font-semibold tabular-nums text-muted-foreground min-[400px]:text-sm">
          {endsAt}
        </span>
      </div>
    </div>
  );
}

type DrivingStatAccent = "cyan" | "green" | "default";

function DrivingStatsGrid({
  items,
}: {
  items: {
    label: string;
    value: string;
    unit?: string;
    accent?: DrivingStatAccent;
  }[];
}) {
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border/80 bg-border/80">
      {items.map((item) => (
        <div
          key={item.label}
          className="min-h-[4.25rem] bg-[#12151C]/90 px-3 py-2.5"
        >
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
            {item.label}
          </p>
          <p
            className={cn(
              "mt-1.5 flex items-baseline gap-1 font-heading font-bold tabular-nums leading-none",
              item.accent === "cyan" && "text-[var(--voltflow-cyan)]",
              item.accent === "green" && "text-[var(--voltflow-green)]",
              (!item.accent || item.accent === "default") && "text-foreground",
            )}
          >
            <span className="text-xl tracking-normal">{item.value}</span>
            {item.unit ? (
              <span className="text-xs font-semibold text-muted-foreground">
                {item.unit}
              </span>
            ) : null}
          </p>
        </div>
      ))}
    </div>
  );
}

function drivingStatParts(
  value: number | null | undefined,
  digits: number,
  unit: string,
): { value: string; unit?: string } {
  if (value == null || !Number.isFinite(value)) return { value: "—" };
  return { value: fmt(value, digits), unit };
}

function RangeBadge({
  value,
  explanation,
  onExplain,
  onReserve,
}: {
  value: string | null;
  explanation?: MetricExplanation;
  onExplain?: () => void;
  onReserve?: () => void;
}) {
  const longPressProps = useLongPress(
    onReserve ?? onExplain ?? (() => {}),
    onExplain ?? (() => {}),
  );
  if (!value && !explanation) return null;

  const className =
    "absolute inset-x-0 bottom-0 z-10 mx-auto flex min-h-11 w-fit items-center rounded-full border border-[var(--voltflow-cyan)]/35 bg-[#10151D]/95 px-3 py-1 font-heading text-sm font-bold tracking-normal text-[var(--voltflow-cyan)] shadow-[0_0_18px_rgba(0,209,255,0.18)] tabular-nums";
  return explanation ? (
    <button
      type="button"
      className={`${className} gap-1.5`}
      {...longPressProps}
    >
      {value ?? "—"}
      <Info className="size-3.5 shrink-0 opacity-60" aria-hidden />
    </button>
  ) : (
    <div className={className}>{value}</div>
  );
}

function ParkChargeEstimatePanel({
  currency,
  estimatePowerKw,
  estimateProviderType,
  estimateUserProviderId,
  estimateTariffType,
  homeChargerPowerKw,
  locale,
  parkEstimate,
  setEstimatePowerKw,
  setEstimateProviderType,
  setEstimateUserProviderId,
  setEstimateTariffType,
  t,
  allProviderOptions,
  parseProviderSelectValue,
  explanations,
  onExplain,
}: {
  currency: Currency;
  estimatePowerKw: string;
  estimateProviderType: ChargingProviderType;
  estimateUserProviderId: string | null;
  estimateTariffType: ChargingTariffType;
  homeChargerPowerKw?: number | null;
  locale: Locale;
  parkEstimate: {
    cost: number;
    durationSeconds: number;
    gridEnergyKwh: number;
    pricePerKwh: number;
  } | null;
  setEstimatePowerKw: (value: string) => void;
  setEstimateProviderType: (value: ChargingProviderType) => void;
  setEstimateUserProviderId: (value: string | null) => void;
  setEstimateTariffType: (value: ChargingTariffType) => void;
  t: (key: TranslationKey, values?: Record<string, string | number>) => string;
  allProviderOptions: { value: string; label: string }[];
  parseProviderSelectValue: (value: string | null | undefined) => {
    providerType: ChargingProviderType;
    userProviderId: string | null;
  };
  explanations?: {
    time: MetricExplanation;
    energy: MetricExplanation;
    cost: MetricExplanation;
  };
  onExplain?: (explanation: MetricExplanation) => void;
}) {
  const timePress = useLongPress(() => {
    if (explanations) onExplain?.(explanations.time);
  });
  const energyPress = useLongPress(() => {
    if (explanations) onExplain?.(explanations.energy);
  });
  const costPress = useLongPress(() => {
    if (explanations) onExplain?.(explanations.cost);
  });
  const durationText = parkEstimate
    ? formatDuration(Math.round(parkEstimate.durationSeconds))
    : "—";
  const costText: ReactNode = parkEstimate ? (
    <CurrencyAmount
      currency={currency}
      value={parkEstimate.cost}
      locale={locale}
    />
  ) : (
    "—"
  );
  const detailText = parkEstimate
    ? `${t("dashboard.estimateDetailCompact", {
        energy: fmt(parkEstimate.gridEnergyKwh, 1),
        price: formatCurrencyAmount(currency, parkEstimate.pricePerKwh, locale),
      })}${estimateTariffType === "fast_dc" ? ` · ${t("dashboard.estimateDcTaper")}` : ""}`
    : t("dashboard.estimateUnavailable");

  return (
    <div className="grid gap-2.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            {t("dashboard.parkEstimateEyebrow")}
          </p>
          <h2 className="mt-0.5 font-heading text-sm font-bold leading-tight tracking-normal">
            {t("dashboard.parkEstimateTitle")}
          </h2>
        </div>
        <div className="shrink-0 rounded-full border border-[var(--voltflow-green)]/25 bg-[var(--voltflow-green)]/10 px-2 py-0.5 text-xs font-bold text-[var(--voltflow-green)]">
          100%
        </div>
      </div>

      <div
        className="grid grid-cols-3 gap-1 rounded-full border border-border/70 bg-[#12151C]/70 p-0.5"
        aria-label={t("dashboard.estimateType")}
      >
        {CHARGE_TYPE_OPTIONS.map((item) => {
          const selected = item.value === estimateTariffType;
          return (
            <button
              key={item.value}
              type="button"
              onClick={() => {
                const next = item.value;
                setEstimateTariffType(next);
                setEstimatePowerKw(
                  String(defaultEstimatePowerKw(next, homeChargerPowerKw)),
                );
              }}
              className={cn(
                "min-h-6 rounded-full px-2 py-1 font-heading text-xs font-bold uppercase tracking-[0.08em] transition",
                selected
                  ? "bg-[var(--voltflow-green)]/18 text-[var(--voltflow-green)]"
                  : "text-muted-foreground hover:text-foreground",
              )}
              aria-pressed={selected}
            >
              {t(item.labelKey)}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-[1fr_4.35rem] gap-2">
        <div className="space-y-1">
          <Label
            htmlFor="park-estimate-provider"
            className="text-xs uppercase tracking-[0.12em] text-muted-foreground"
          >
            {t("dashboard.estimateProvider")}
          </Label>
          <Select
            value={
              estimateUserProviderId
                ? `up_${estimateUserProviderId}`
                : estimateProviderType
            }
            onValueChange={(value) => {
              const parsed = parseProviderSelectValue(value);
              setEstimateProviderType(parsed.providerType);
              setEstimateUserProviderId(parsed.userProviderId);
            }}
            items={allProviderOptions.map((item) => ({
              value: item.value,
              label: item.label,
            }))}
          >
            <SelectTrigger
              id="park-estimate-provider"
              className="h-8 rounded-xl px-2 text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {allProviderOptions.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label
            htmlFor="park-estimate-power"
            className="text-xs uppercase tracking-[0.12em] text-muted-foreground"
          >
            kW
          </Label>
          <Input
            id="park-estimate-power"
            type="text"
            inputMode="decimal"
            pattern="[0-9]*[,.]?[0-9]*"
            value={estimatePowerKw}
            onChange={(event) => setEstimatePowerKw(event.target.value)}
            className="h-8 rounded-xl px-2 text-xs"
          />
        </div>
      </div>

      <div className="rounded-2xl border border-border/70 bg-[#12151C]/55 px-3 py-2">
        <button
          type="button"
          className="flex min-h-11 w-full items-baseline justify-between gap-2 text-left"
          {...timePress}
        >
          <span className="flex items-center gap-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {t("dashboard.estimateTimeToFull")}
            {explanations ? (
              <Info className="size-3.5 shrink-0 opacity-60" aria-hidden />
            ) : null}
          </span>
          <span className="font-heading text-base font-bold tabular-nums">
            {durationText}
          </span>
        </button>
        <button
          type="button"
          className="mt-1 flex min-h-11 w-full items-baseline justify-between gap-2 text-left"
          {...costPress}
        >
          <span className="flex items-center gap-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {t("dashboard.estimateCostToFull")}
            {explanations ? (
              <Info className="size-3.5 shrink-0 opacity-60" aria-hidden />
            ) : null}
          </span>
          <span className="font-heading text-base font-bold tabular-nums">
            {costText}
          </span>
        </button>
      </div>
      <button
        type="button"
        className="flex min-h-11 max-w-full items-center gap-1.5 truncate text-left text-[10px] leading-4 text-muted-foreground"
        {...energyPress}
      >
        <span className="truncate">{detailText}</span>
        {explanations ? (
          <Info className="size-3.5 shrink-0 opacity-60" aria-hidden />
        ) : null}
      </button>
    </div>
  );
}

function DashboardLoadingSkeleton() {
  return (
    <>
      <section className="voltflow-card overflow-hidden p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3 w-16 rounded" />
            <Skeleton className="h-7 w-32 rounded-xl" />
          </div>
          <Skeleton className="h-7 w-16 rounded-full" />
        </div>
        <div className="mt-3 grid grid-cols-[116px_minmax(0,1fr)] items-center gap-3">
          <Skeleton className="aspect-square max-w-[132px] rounded-full" />
          <div className="space-y-3">
            <Skeleton className="h-10 w-full rounded-xl" />
            <div className="grid grid-cols-2 gap-2">
              <Skeleton className="h-16 rounded-xl" />
              <Skeleton className="h-16 rounded-xl" />
            </div>
          </div>
        </div>
        <Skeleton className="mt-4 h-14 w-full rounded-full" />
      </section>
      <div className="grid gap-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton key={index} className="h-[92px] rounded-2xl" />
        ))}
      </div>
    </>
  );
}

export function DashboardView({
  initialData,
  simulation,
}: {
  initialData?: DashboardBootstrapData;
  simulation?: {
    car: Car;
    session: ChargingSessionRow | null;
    saveTariff: typeof updateChargingSessionTariff;
  };
}) {
  const router = useRouter();
  const appPath = useAppPath();
  const qc = useQueryClient();
  const pageVisible = usePageVisible();
  const heroReadyReported = useRef(false);
  useVoltflowMateTripRealtimeInvalidation();
  const [showDeferredDetails, setShowDeferredDetails] = useState(false);
  const [openMetric, setOpenMetric] = useState<
    MetricExplanation["metricKey"] | null
  >(null);
  const {
    data: carsResult,
    isLoading: loadingCars,
    isError: carsError,
    refetch: refetchCars,
  } = useCarsQuery(
    initialData ? { cars: initialData.cars, preferredCarId: null } : undefined,
  );
  const cars = simulation ? [simulation.car] : carsResult?.cars;
  const preferredCarId = carsResult?.preferredCarId ?? null;
  // A car row with no telemetry ever received is treated the same as having no car:
  // there is nothing real to show, so the demo preview applies here too.
  const { data: vehicleConnection } = useVehicleConnection();
  const treatAsNoCar =
    !simulation && (cars?.length === 0 || vehicleConnection?.connected === false);
  // Distinguishes "no car row yet" (send to /cars/new) from "car added, APK never
  // paired" (send to /onboarding to pair Mate) -- same demo treatment, different CTA.
  const needsPairing =
    (cars?.length ?? 0) > 0 && vehicleConnection?.connected === false;
  const { data: userProviderRows = [] } = useUserProvidersQuery();
  const userProviderMap = useUserProviderMap();
  const allProviderOptions = useMemo(() => {
    const userOpts = userProviderRows.map((p) => ({
      value: `up_${p.id}` as const,
      label: p.label,
      userProviderId: p.id,
    }));
    return [CUSTOM_PROVIDER_OPTION, ...userOpts];
  }, [userProviderRows]);

  /** Convert a select value to (providerType, userProviderId) pair. */
  function parseProviderSelectValue(value: string | null | undefined): {
    providerType: ChargingProviderType;
    userProviderId: string | null;
  } {
    if (typeof value === "string" && value.startsWith("up_")) {
      return { providerType: "user_provider", userProviderId: value.slice(3) };
    }
    return {
      providerType: (value as ChargingProviderType) ?? "custom",
      userProviderId: null,
    };
  }
  const { data: voltflowMateLive = [], isLoading: loadingLive } =
    useVoltflowMateLiveQuery(initialData?.liveSnapshots);
  const persistedSelectedCarId = useAppPreferences((s) => s.selectedCarId);
  const setSelectedCarId = useAppPreferences((s) => s.setSelectedCarId);
  const savedDefaultPrice = useAppPreferences((s) => s.defaultPricePerKwh);
  const defaultPrice = simulation ? 0 : savedDefaultPrice;
  const homePricePerKwh = useAppPreferences((s) => s.homePricePerKwh);
  const commercialAcPricePerKwh = useAppPreferences(
    (s) => s.commercialAcPricePerKwh,
  );
  const fastDcPricePerKwh = useAppPreferences((s) => s.fastDcPricePerKwh);
  const currency = useAppPreferences((s) => s.currency);
  const { locale, t } = useTranslation(initialData?.locale);

  const { data: sessions, isLoading: loadingSessions } = useQuery({
    queryKey: queryKeys.sessions,
    queryFn: fetchSessions,
    initialData: initialData?.sessions,
    // Shared cadence — see chargingSessionsRefetchInterval. Was a flat 1s while
    // charging, which (via shortest-interval-wins on the shared queryKeys.sessions)
    // silently overrode the tiered background-sync poll whenever this screen mounted.
    refetchInterval: (query) =>
      chargingSessionsRefetchInterval(
        query.state.data as ChargingSessionRow[] | undefined,
        pageVisible,
      ),
  });

  const { data: tariffLocations = [] } = useQuery({
    queryKey: queryKeys.tariffLocations,
    queryFn: async () => {
      if (isDevAppRoute()) return [];
      const supabase = createClient();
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
  });

  const selectedCarId =
    simulation?.car.id ??
    persistedSelectedCarId ??
    initialData?.selectedCarId ??
    (cars?.length === 1 ? cars[0].id : null);
  const selectedCar = cars?.find((c) => c.id === selectedCarId) ?? null;
  const selectedCarImage = selectedCar
    ? CAR_IMAGE_BY_GENERATION[selectedCar.model_generation]
    : null;
  const scopedVehicleId = selectedCar?.vehicle_alias ?? null;

  const baseVoltflowMateSnapshot = useMemo(
    () =>
      scopedVehicleId
        ? resolveLiveSnapshotForVehicle(voltflowMateLive, scopedVehicleId)
        : null,
    [voltflowMateLive, scopedVehicleId],
  );
  const dashboardDevSnapshot = useDashboardDevSnapshot();
  const latestVoltflowMateSnapshot = useDashboardDevSnapshotOverride(
    baseVoltflowMateSnapshot,
  );
  const forceDevMockMode = Boolean(dashboardDevSnapshot);
  const forceDevParkMode = dashboardDevSnapshot?.mode === "park";

  const activeSession = useMemo(() => {
    if (simulation) return simulation.session;
    if (forceDevMockMode || !selectedCar) return null;
    return (
      sessions?.find(
        (s) => s.status === "charging" && s.car_id === selectedCar.id,
      ) ?? null
    );
  }, [simulation, forceDevMockMode, sessions, selectedCar]);

  const nowMs = useTickingClock(Boolean(activeSession) || pageVisible);

  const vehicleMode = deriveDashboardVehicleMode({
    snapshot: latestVoltflowMateSnapshot,
    nowMs,
    hasActiveSession: Boolean(activeSession),
  });

  // Raw telemetry says charging; may still be a frozen Di+ reading (see
  // isChargingMode/chargingTileKw below, which fold in isFrozenLiveChargeReading).
  const rawIsChargingMode =
    vehicleMode === "app_charging" || vehicleMode === "live_charging";
  const { data: recentChargeSamples = [] } =
    useVoltflowMateRecentChargeSamplesQuery(
      scopedVehicleId,
      rawIsChargingMode && !forceDevMockMode,
    );

  const tripVehicleId =
    latestVoltflowMateSnapshot?.vehicle_id ?? scopedVehicleId;
  const { data: latestTrips = [], isLoading: loadingTrips } =
    useLatestVoltflowMateTripsQuery(
      tripVehicleId,
      50,
      Boolean(tripVehicleId) && !forceDevMockMode,
      vehicleMode !== "driving",
    );

  // "Walk to my car": last known GPS (live snapshot, else last trip's final GPS
  // point — see useVehicleLastKnownLocation) handed off to the phone's native
  // maps app. Hidden while driving (nonsensical) or with no location at all.
  const { location: walkToCarLocation } = useVehicleLastKnownLocation(
    simulation ? null : scopedVehicleId,
    latestVoltflowMateSnapshot,
  );
  const walkToCarIsIos = useSyncExternalStore(
    noopSubscribe,
    isIos,
    () => false,
  );
  const walkToCarHref = walkToCarLocation
    ? buildWalkingDirectionsUrl(
        walkToCarLocation.lat,
        walkToCarLocation.lon,
        walkToCarIsIos,
      )
    : null;
  const walkToCarTimeAgo = walkToCarLocation
    ? formatTimeAgo(walkToCarLocation.deviceTimeIso, nowMs, (key, values) =>
        String(t(key, values)),
      )
    : null;
  const walkToCarCaption =
    walkToCarLocation && walkToCarTimeAgo
      ? String(
          t(
            walkToCarLocation.source === "live"
              ? "dashboard.walkToCarLive"
              : "dashboard.walkToCarLastTrip",
            { value: walkToCarTimeAgo },
          ),
        )
      : null;
  const showWalkToCar = Boolean(walkToCarHref) && vehicleMode !== "driving";

  const carSessions = useMemo(() => {
    if (forceDevMockMode) return [];
    if (!sessions) return [];
    if (!selectedCar) return [];
    return sessions.filter((s) => s.car_id === selectedCar.id);
  }, [forceDevMockMode, sessions, selectedCar]);

  const latestSession = carSessions[0] ?? null;
  const latestTrip = forceDevMockMode ? null : (latestTrips[0] ?? null);

  useEffect(() => {
    if (simulation || !cars?.length || selectedCarId || cars.length !== 1) return;
    const exists = cars.some((c) => c.id === selectedCarId);
    if (!exists) {
      const nextId =
        (preferredCarId && cars.some((c) => c.id === preferredCarId)
          ? preferredCarId
          : cars[0].id) ?? cars[0].id;
      setSelectedCarId(nextId);
    }
  }, [simulation, cars, preferredCarId, selectedCarId, setSelectedCarId]);

  const scopedLiveSnapshots = useMemo(
    () => simulation
      ? (latestVoltflowMateSnapshot ? [latestVoltflowMateSnapshot] : [])
      : filterLiveSnapshotsForVehicle(voltflowMateLive, scopedVehicleId),
    [simulation, latestVoltflowMateSnapshot, voltflowMateLive, scopedVehicleId],
  );

  const liveActive = useMemo(() => {
    if (!activeSession?.started_at) return null;
    const startedAtMs = Date.parse(activeSession.started_at);
    return deriveChargingSessionLiveBundle({
      snapshots: scopedLiveSnapshots,
      params: chargingParamsFromSession(activeSession),
      startedAtMs,
      nowMs,
    }).display;
  }, [activeSession, scopedLiveSnapshots, nowMs]);

  const [ringDisplay, setRingDisplay] = useState<"percent" | "energy">(
    "percent",
  );
  const [dialogOpen, setDialogOpen] = useState(false);
  const tariffTileRef = useRef<HTMLButtonElement>(null);
  const [tariffSessionId, setTariffSessionId] = useState<string | null>(null);
  const [savingTariff, setSavingTariff] = useState(false);
  const tariffSession =
    activeSession?.id === tariffSessionId ? activeSession : null;
  const [startPct, setStartPct] = useState("42");
  const [targetPct, setTargetPct] = useState("100");
  const [chargerKw, setChargerKw] = useState("");
  const [price, setPrice] = useState(String(defaultPrice));
  const [priceTouched, setPriceTouched] = useState(false);
  const [manualProviderType, setManualProviderType] =
    useState<ChargingProviderType>("custom");
  const [manualUserProviderId, setManualUserProviderId] = useState<
    string | null
  >(null);
  const [manualTariffType, setManualTariffType] = useState<
    "auto" | ChargingTariffType
  >("auto");
  // The park calculator's last choices survive a reload (localStorage, via the
  // app-preferences store). The `*Touched` flags persist alongside the values and
  // decide precedence: a field the user set by hand stays put, while an untouched
  // field keeps auto-filling from the GPS-matched tariff location below.
  const savedEstimateTariffType = useAppPreferences(
    (s) => s.parkEstimateTariffType,
  );
  const savedEstimateProviderType = useAppPreferences(
    (s) => s.parkEstimateProviderType,
  );
  const savedEstimateUserProviderId = useAppPreferences(
    (s) => s.parkEstimateUserProviderId,
  );
  const savedEstimatePowerKw = useAppPreferences((s) => s.parkEstimatePowerKw);
  const savedEstimateTariffTouched = useAppPreferences(
    (s) => s.parkEstimateTariffTouched,
  );
  const savedEstimateProviderTouched = useAppPreferences(
    (s) => s.parkEstimateProviderTouched,
  );
  const savedEstimatePowerTouched = useAppPreferences(
    (s) => s.parkEstimatePowerTouched,
  );
  const setParkEstimatePrefs = useAppPreferences((s) => s.setParkEstimate);

  const [estimateTariffType, setEstimateTariffType] =
    useState<ChargingTariffType>(savedEstimateTariffType ?? "home");
  const [estimateProviderType, setEstimateProviderType] =
    useState<ChargingProviderType>(savedEstimateProviderType ?? "home");
  const [estimateUserProviderId, setEstimateUserProviderId] = useState<
    string | null
  >(savedEstimateUserProviderId);
  const [estimatePowerKw, setEstimatePowerKw] = useState(
    savedEstimatePowerKw ??
      String(
        defaultEstimatePowerKw("home", selectedCar?.default_charger_power_kw),
      ),
  );
  const [estimateTariffTouched, setEstimateTariffTouched] = useState(
    savedEstimateTariffTouched,
  );
  const [estimateProviderTouched, setEstimateProviderTouched] = useState(
    savedEstimateProviderTouched,
  );
  const [estimatePowerTouched, setEstimatePowerTouched] = useState(
    savedEstimatePowerTouched,
  );
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [checkoutErrors, setCheckoutErrors] = useState<QuickSessionFieldErrors>(
    {},
  );
  const startPctInputRef = useRef<HTMLInputElement>(null);
  const targetPctInputRef = useRef<HTMLInputElement>(null);
  const chargerKwInputRef = useRef<HTMLInputElement>(null);
  const priceInputRef = useRef<HTMLInputElement>(null);
  const hasMounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const latestVoltflowMateSoc = snapshotSoc(latestVoltflowMateSnapshot);
  const liveStartPct = liveStartPercent(latestVoltflowMateSnapshot);

  const statusLabel = String(t(dashboardVehicleStatusLabelKey(vehicleMode)));

  // How long ago the car actually reported. Only meaningful for the non-live modes:
  // driving and both charging modes are fresh by definition (<=90s), so a "12s ago"
  // line there is noise.
  const lastSeenLabel =
    (vehicleMode === "parked" || vehicleMode === "stale") &&
    latestVoltflowMateSnapshot?.received_at
      ? formatTimeAgo(
          latestVoltflowMateSnapshot.received_at,
          nowMs,
          (key, values) => String(t(key, values)),
        )
      : null;

  const hasLiveChargingData =
    isChargingTelemetry(latestVoltflowMateSnapshot) &&
    isFreshLiveSnapshot(latestVoltflowMateSnapshot, nowMs);

  const actionButtonStatus =
    vehicleMode === "app_charging"
      ? "charging"
      : vehicleMode === "driving"
        ? "driving"
        : "idle";

  const canStartSession =
    !simulation &&
    hasMounted &&
    selectedCar &&
    !activeSession &&
    canStartChargingSession(vehicleMode);

  // null when the car has never reported a SOC and no session carries one. Showing
  // "—" beats falling back to the manual start-percent input, which used to render a
  // confident-looking number the car never sent.
  const currentPercent: number | null = forceDevParkMode
    ? (latestVoltflowMateSoc ?? 64)
    : (liveActive?.currentPercent ??
      activeSession?.current_percent ??
      latestVoltflowMateSoc ??
      latestSession?.current_percent ??
      null);

  const packCapacityKwh = selectedCar?.battery_capacity_kwh;
  const availableKwh =
    currentPercent == null
      ? null
      : availableBatteryKwh(packCapacityKwh, currentPercent);
  const packTileValue =
    packCapacityKwh != null && availableKwh != null
      ? `${fmt(availableKwh, 1)} / ${fmt(packCapacityKwh, 1)} kWh`
      : packCapacityKwh != null
        ? `— / ${fmt(packCapacityKwh, 1)} kWh`
        : "-- kWh";

  const ringToggleAriaLabel =
    ringDisplay === "percent"
      ? (t("dashboard.ringToggleEnergy") as string)
      : (t("dashboard.ringTogglePercent") as string);

  const displayChargePowerKw = resolveDisplayChargePowerKw({
    snapshot: latestVoltflowMateSnapshot,
    sessionChargerPowerKw: activeSession?.charger_power_kw,
    defaultChargerPowerKw: selectedCar?.default_charger_power_kw,
  });
  const freshLiveChargePowerKw = isFreshLiveSnapshot(
    latestVoltflowMateSnapshot,
    nowMs,
  )
    ? snapshotChargePowerKw(latestVoltflowMateSnapshot)
    : null;
  const liveChargeType =
    latestVoltflowMateSnapshot?.telemetry?.charge_type?.toUpperCase();
  const dashboardChargePowerKw =
    activeSession && liveActive
      ? resolveChargingEtaPowerKw({
          freshLivePowerKw: freshLiveChargePowerKw,
          chargedGridEnergyKwh: liveActive.chargedEnergyKwh,
          elapsedSeconds: liveActive.elapsedSeconds,
          socGainPercent:
            liveActive.currentPercent - activeSession.start_percent,
          fallbackPowerKw: displayChargePowerKw,
          isDc:
            activeSession.tariff_type === "fast_dc" || liveChargeType === "DC",
        })
      : displayChargePowerKw;
  // `dashboardChargePowerKw` is grid-side, except when it is the measured pack V × I reading,
  // which is battery-side. The time-left maths divides energy by the efficiency itself, so
  // that reading is converted first; otherwise the loss is applied twice and the ETA comes out
  // ≈ 2 % (AC) / ≈ 11 % (DC) too long.
  const dashboardEtaPowerKw = gridSidePowerForEta(
    dashboardChargePowerKw,
    snapshotMeasuredChargePowerKw(latestVoltflowMateSnapshot, nowMs),
    activeSession?.efficiency_percent,
  );

  const dashboardHeroDriveMetrics = useMemo(
    () =>
      latestVoltflowMateSnapshot
        ? computeHeroDriveMetrics({
            sessions: sessions ?? [],
            carId: selectedCar?.id ?? null,
            trips: latestTrips,
            snapshot: latestVoltflowMateSnapshot,
            batteryCapacityKwh: selectedCar?.battery_capacity_kwh ?? null,
          })
        : null,
    [
      latestVoltflowMateSnapshot,
      sessions,
      selectedCar?.id,
      selectedCar?.battery_capacity_kwh,
      latestTrips,
    ],
  );

  const rangeEstimate = useVehicleRangeEstimate({
    baseSnapshot: forceDevMockMode
      ? latestVoltflowMateSnapshot
      : baseVoltflowMateSnapshot,
    scopedVehicleId,
    batteryCapacityKwh: selectedCar?.battery_capacity_kwh,
    reserveSocPercent: selectedCar?.range_reserve_soc_percent ?? 0,
    fallbackSoc: currentPercent,
    recentTripsOverride: forceDevMockMode
      ? []
      : dashboardHeroDriveMetrics?.rangeEstimateTrips,
  });
  // Phase 4c (BACKLOG.md): display-only trust-corrected car promise, shown in the AI Range
  // explainer sheet behind a per-device switch. Never feeds rangeEstimate above.
  const { data: rangeTrustData } = useRangeTrustQuery(simulation ? null : scopedVehicleId);
  const rangeTrust = rangeTrustData?.trust ?? null;
  const rawCarPromiseKm =
    latestVoltflowMateSnapshot?.telemetry.range_est_km ?? null;
  const correctedCarPromiseKm = correctCarPromise(rawCarPromiseKm, rangeTrust);
  const carPromiseExplain =
    correctedCarPromiseKm != null && rangeTrust && rawCarPromiseKm != null
      ? {
          rawKm: rawCarPromiseKm,
          correctedKm: correctedCarPromiseKm,
          factor: rangeTrust.factor,
          cycles: rangeTrust.sampleCycles,
        }
      : null;
  const rangeReserveSoc = selectedCar?.range_reserve_soc_percent ?? 0;
  // Switch ON → the badge shows the corrected car promise; OFF → the AI model value. The
  // corrected value has no reserve suffix: it is the car's own figure, not reserve-aware.
  const [carPromiseEnabled] = useCarPromiseEnabled();
  const rangeDetail =
    carPromiseEnabled && carPromiseExplain
      ? `≈ ${fmt(carPromiseExplain.correctedKm)} km`
      : rangeEstimate?.estimatedRangeKm != null
        ? `≈ ${fmt(rangeEstimate.estimatedRangeKm)} km${
            rangeReserveSoc > 0
              ? ` ${String(t("dashboard.rangeReserveSuffix", { soc: rangeReserveSoc }))}`
              : ""
          }`
        : null;
  const rangeExplanation = useMemo(() => {
    const snapshot = forceDevMockMode
      ? latestVoltflowMateSnapshot
      : baseVoltflowMateSnapshot;
    if (!snapshot) return null;
    return explainAiRange({
      snapshot,
      recentTrips: forceDevMockMode
        ? []
        : (dashboardHeroDriveMetrics?.rangeEstimateTrips ?? []),
      batteryCapacityKwh: selectedCar?.battery_capacity_kwh ?? null,
      reserveSocPercent: selectedCar?.range_reserve_soc_percent ?? 0,
      estimate: rangeEstimate,
    });
  }, [
    forceDevMockMode,
    latestVoltflowMateSnapshot,
    baseVoltflowMateSnapshot,
    dashboardHeroDriveMetrics?.rangeEstimateTrips,
    selectedCar?.battery_capacity_kwh,
    selectedCar?.range_reserve_soc_percent,
    rangeEstimate,
  ]);

  const [reserveEditorOpen, setReserveEditorOpen] = useState(false);
  const handleReserveSelect = async (step: number) => {
    if (simulation || !selectedCar) return;
    const { error } = await createClient()
      .from("cars")
      .update({ range_reserve_soc_percent: step })
      .eq("id", selectedCar.id)
      .eq("user_id", selectedCar.user_id);
    if (error) {
      toast.error(t("settings.rangeReserve.saveError") as string);
      return;
    }
    await qc.invalidateQueries({ queryKey: queryKeys.cars });
    toast.success(t("settings.rangeReserve.saved") as string);
  };

  const estimateLocation = useMemo(() => {
    const lat = latestVoltflowMateSnapshot?.location?.lat;
    const lon = latestVoltflowMateSnapshot?.location?.lon;
    return typeof lat === "number" && typeof lon === "number"
      ? { lat, lon }
      : null;
  }, [
    latestVoltflowMateSnapshot?.location?.lat,
    latestVoltflowMateSnapshot?.location?.lon,
  ]);

  const estimateTariffLocationMatch = useMemo(
    () => resolveTariffLocationMatch(estimateLocation, tariffLocations),
    [estimateLocation, tariffLocations],
  );

  useEffect(() => {
    const matchedPreset = estimateTariffLocationMatch?.preset;
    const nextTariffType = matchedPreset?.tariff_type ?? "home";
    const nextProviderType = matchedPreset?.provider_type ?? "home";

    if (!estimateTariffTouched) {
      setEstimateTariffType(nextTariffType);
    }
    if (!estimateProviderTouched) {
      setEstimateProviderType(nextProviderType);
    }
    if (!estimatePowerTouched) {
      setEstimatePowerKw(
        String(
          defaultEstimatePowerKw(
            nextTariffType,
            selectedCar?.default_charger_power_kw,
          ),
        ),
      );
    }
  }, [
    estimatePowerTouched,
    estimateProviderTouched,
    estimateTariffLocationMatch?.preset?.provider_type,
    estimateTariffLocationMatch?.preset?.tariff_type,
    estimateTariffTouched,
    selectedCar?.default_charger_power_kw,
  ]);

  const activeChargingStats = useMemo(() => {
    if (!activeSession || !liveActive) return null;

    const effectivePricePerKwh =
      activeSession.tariff_manual || activeSession.price_per_kwh > 0
        ? activeSession.price_per_kwh
        : defaultPrice;
    const capacityKwh = activeSession.battery_capacity_kwh;
    const currentSoc = Math.min(100, Math.max(0, liveActive.currentPercent));
    const remainingGridEnergyKwh =
      capacityKwh > 0 && activeSession.efficiency_percent > 0
        ? energyFromGridKwh(
            energyNeededKwh(capacityKwh, currentSoc, 100),
            activeSession.efficiency_percent,
          )
        : null;
    // "Price to 100%" is the complete session budget: energy from the
    // session's starting SOC through 100%, including what has already been
    // delivered. The remaining energy above is still used for time-left.
    const totalGridEnergyToFullKwh =
      capacityKwh > 0 && activeSession.efficiency_percent > 0
        ? energyFromGridKwh(
            energyNeededKwh(capacityKwh, activeSession.start_percent, 100),
            activeSession.efficiency_percent,
          )
        : null;
    const hasPricing =
      activeSession.tariff_schedule != null ||
      effectivePricePerKwh > 0 ||
      activeSession.tariff_manual;
    let costToFull: number | null = null;
    let appliedPrice = effectivePricePerKwh;
    let costBreakdown:
      | ReturnType<typeof deriveSessionProgressFromSoc>["tariffBreakdown"]
      | undefined;
    if (hasPricing && totalGridEnergyToFullKwh != null) {
      if (activeSession.tariff_schedule && activeSession.started_at) {
        const params = chargingParamsFromSession(activeSession);
        const startedAtMs = Date.parse(activeSession.started_at);
        const remainingSeconds =
          remainingGridEnergyKwh != null &&
          dashboardEtaPowerKw != null &&
          dashboardEtaPowerKw > 0
            ? (remainingGridEnergyKwh / dashboardEtaPowerKw) * 3600
            : null;
        const projectedEndMs =
          remainingSeconds != null && remainingSeconds > 0
            ? nowMs + remainingSeconds * 1000
            : capChargeIntervalEndMs({
                startedAtMs,
                intervalEndMs: nowMs,
                startPercent: activeSession.start_percent,
                targetPercent: 100,
                chargerPowerKw: params.chargerPowerKw,
                batteryCapacityKwh: capacityKwh,
                achievedPercent: liveActive.currentPercent,
              });
        const split = splitChargingCostBySchedule({
          schedule: activeSession.tariff_schedule,
          startedAtMs,
          endedAtMs: Math.max(startedAtMs, projectedEndMs),
          energyKwh: totalGridEnergyToFullKwh,
        });
        costToFull = split.totalCost;
        costBreakdown = split.items;
        appliedPrice = split.weightedPricePerKwh;
      } else {
        costToFull = costFromGridEnergy(
          totalGridEnergyToFullKwh,
          effectivePricePerKwh,
        );
      }
    }
    const availableKwh = availableBatteryKwh(capacityKwh, currentSoc);
    const packValue =
      capacityKwh > 0 && availableKwh != null
        ? `${fmt(availableKwh, 1)} / ${fmt(capacityKwh, 1)} kWh`
        : capacityKwh > 0
          ? `— / ${fmt(capacityKwh, 1)} kWh`
          : "-- kWh";
    const timeLeftSeconds = activeChargingTimeLeftSeconds({
      batteryCapacityKwh: capacityKwh,
      currentPercent: currentSoc,
      efficiencyPercent: activeSession.efficiency_percent,
      powerKw: remainingGridEnergyKwh != null ? dashboardEtaPowerKw : null,
      fallbackSeconds: liveActive.remainingSeconds,
    });

    return {
      chargedEnergyKwh: liveActive.chargedEnergyKwh,
      timeLeft: formatDuration(Math.round(timeLeftSeconds)),
      timeLeftSeconds,
      timePowerKw: remainingGridEnergyKwh != null ? dashboardEtaPowerKw : null,
      costToFull,
      costBreakdown,
      packValue,
      currentSoc,
      effectivePricePerKwh: appliedPrice,
    };
  }, [
    activeSession,
    currency,
    defaultPrice,
    dashboardEtaPowerKw,
    liveActive,
    locale,
    nowMs,
  ]);

  const parkEstimate = useMemo(() => {
    const capacityKwh =
      typeof packCapacityKwh === "number" &&
      Number.isFinite(packCapacityKwh) &&
      packCapacityKwh > 0
        ? packCapacityKwh
        : null;
    const soc =
      typeof currentPercent === "number" && Number.isFinite(currentPercent)
        ? Math.min(100, Math.max(0, currentPercent))
        : null;
    const powerKw = parseDecimalInput(estimatePowerKw);
    if (capacityKwh == null || soc == null || powerKw == null || powerKw <= 0) {
      return null;
    }

    const pricePerKwh = resolveTariffPrice(
      estimateTariffType,
      {
        default_price_per_kwh: defaultPrice,
        home_price_per_kwh: homePricePerKwh,
        commercial_ac_price_per_kwh: commercialAcPricePerKwh,
        fast_dc_price_per_kwh: fastDcPricePerKwh,
      },
      estimateProviderType,
      estimateUserProviderId,
      userProviderMap,
    );
    const packEnergyKwh = energyNeededKwh(capacityKwh, soc, 100);
    const gridEnergyKwh = energyFromGridKwh(
      packEnergyKwh,
      selectedCar?.default_efficiency_percent ?? 90,
    );
    const durationSeconds = chargingSecondsToFull({
      batteryCapacityKwh: capacityKwh,
      currentPercent: soc,
      efficiencyPercent: selectedCar?.default_efficiency_percent ?? 90,
      powerKw,
      tariffType: estimateTariffType,
    });
    const cost = costFromGridEnergy(gridEnergyKwh, pricePerKwh);

    return {
      cost,
      durationSeconds,
      gridEnergyKwh,
      pricePerKwh,
    };
  }, [
    commercialAcPricePerKwh,
    currentPercent,
    defaultPrice,
    estimatePowerKw,
    estimateProviderType,
    estimateUserProviderId,
    estimateTariffType,
    fastDcPricePerKwh,
    homePricePerKwh,
    packCapacityKwh,
    userProviderMap,
    selectedCar?.default_efficiency_percent,
  ]);

  const showParkEstimate =
    (vehicleMode === "parked" || vehicleMode === "stale") && !activeSession;

  const parkExplanations = useMemo(() => {
    const efficiencyPercent = selectedCar?.default_efficiency_percent ?? 90;
    const powerKw = parseDecimalInput(estimatePowerKw);
    const common = {
      batteryCapacityKwh: packCapacityKwh ?? null,
      fromPercent: currentPercent,
      efficiencyPercent,
      sourceAt: latestVoltflowMateSnapshot?.received_at ?? null,
    };
    const time = explainParkChargeTime({
      ...common,
      powerKw,
      tariffType: estimateTariffType,
    });
    const energy = explainParkChargeEnergy(common);
    const cost = explainParkChargeCost({
      ...common,
      pricePerKwh: parkEstimate?.pricePerKwh ?? null,
      currencyUnit: currencySymbols[currency],
    });
    return {
      time: withResultDisplay(
        time,
        parkEstimate
          ? formatDuration(Math.round(parkEstimate.durationSeconds))
          : "—",
      ),
      energy: withResultDisplay(
        energy,
        parkEstimate ? `${fmt(parkEstimate.gridEnergyKwh, 1)} kWh` : "—",
      ),
      cost: withResultDisplay(
        cost,
        parkEstimate
          ? formatCurrencyAmount(currency, parkEstimate.cost, locale)
          : "—",
      ),
    };
  }, [
    selectedCar?.default_efficiency_percent,
    estimatePowerKw,
    packCapacityKwh,
    currentPercent,
    latestVoltflowMateSnapshot?.received_at,
    estimateTariffType,
    parkEstimate,
    currency,
    locale,
  ]);

  const activeExplanations = useMemo(() => {
    if (!activeSession || !liveActive || !activeChargingStats) return null;
    const common = {
      batteryCapacityKwh: activeSession.battery_capacity_kwh,
      efficiencyPercent: activeSession.efficiency_percent,
      sourceAt: latestVoltflowMateSnapshot?.received_at ?? null,
    };
    return {
      time: withResultDisplay(
        explainActiveChargeTime({
          ...common,
          fromPercent: activeChargingStats.currentSoc,
          powerKw: activeChargingStats.timePowerKw,
          fallbackSeconds: liveActive.remainingSeconds,
        }),
        activeChargingStats.timeLeft,
      ),
      cost: withResultDisplay(
        explainActiveChargeCost({
          ...common,
          fromPercent: activeSession.start_percent,
          pricePerKwh: activeChargingStats.costToFull != null
            ? activeChargingStats.effectivePricePerKwh
            : null,
          tariffBreakdown: activeChargingStats.costBreakdown ?? null,
          currencyUnit: currencySymbols[currency],
        }),
        activeChargingStats.costToFull != null
          ? formatCurrencyAmount(
              currency,
              activeChargingStats.costToFull,
              locale,
            )
          : "—",
      ),
    };
  }, [
    activeSession,
    liveActive,
    activeChargingStats,
    latestVoltflowMateSnapshot?.received_at,
    currency,
    locale,
  ]);
  const selectedExplanation =
    openMetric === "aiRange"
      ? rangeExplanation
      : ([
          ...Object.values(parkExplanations),
          ...Object.values(activeExplanations ?? {}),
        ].find((explanation) => explanation.metricKey === openMetric) ?? null);

  const drivingStats =
    vehicleMode === "driving"
      ? drivingStatsFromLive(latestVoltflowMateSnapshot, latestTrip)
      : null;

  // A fresh network heartbeat can still carry a Di+ reading that never changed — don't
  // show a charge power the car stopped actually measuring (see BACKLOG.md "Dashboard
  // live-charging tile can still show a stale kW...").
  const isChargeReadingFrozen =
    rawIsChargingMode && isFrozenLiveChargeReading(recentChargeSamples);
  const isChargingMode = rawIsChargingMode && !isChargeReadingFrozen;
  const chargingTileKw = isChargeReadingFrozen ? null : dashboardChargePowerKw;
  // Two decimals and no "~" only when the tile shows the measured pack V × I reading itself
  // (±0.03 kW). A session average, a fallback, or the resolver's integer-bucket swap is not
  // that value, so it stays approximate: "~", one decimal.
  const measuredTileKw = snapshotMeasuredChargePowerKw(
    latestVoltflowMateSnapshot,
    nowMs,
  );
  const chargingTileLabel =
    chargingTileKw != null &&
    measuredTileKw != null &&
    chargingTileKw === measuredTileKw
      ? `${fmt(chargingTileKw, 2)} kW`
      : `~ ${fmt(chargingTileKw, 1)} kW`;

  const isPageLoading =
    loadingCars || (loadingLive && !latestVoltflowMateSnapshot);

  useEffect(() => {
    if (simulation || heroReadyReported.current || isPageLoading || !selectedCar) return;

    const navigation = performance.getEntriesByType("navigation")[0] as
      PerformanceNavigationTiming | undefined;
    // A client-side route change shares the document's old performance clock. Counting it
    // would turn an otherwise quick dashboard transition into a false multi-minute cold load.
    if (
      !navigation ||
      new URL(navigation.name).pathname !== window.location.pathname
    )
      return;

    heroReadyReported.current = true;

    const durationMs = Math.round(performance.now());
    performance.mark("voltflow:dashboard-hero-ready");
    track("dashboard_hero_ready", {
      duration_bucket: vehicleReadyDurationBucket(durationMs),
      navigation_type: navigation.type,
      release:
        process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local",
    });
  }, [simulation, isPageLoading, selectedCar]);

  useEffect(() => {
    if (isPageLoading || !selectedCar) return;
    const timer = window.setTimeout(() => setShowDeferredDetails(true), 0);
    return () => window.clearTimeout(timer);
  }, [isPageLoading, selectedCar]);

  const clearCheckoutError = (field: QuickSessionField) => {
    setCheckoutErrors((errors) =>
      errors[field] ? { ...errors, [field]: undefined } : errors,
    );
  };

  const focusFirstCheckoutError = (errors: QuickSessionFieldErrors) => {
    const inputs: Record<
      QuickSessionField,
      RefObject<HTMLInputElement | null>
    > = {
      startPct: startPctInputRef,
      targetPct: targetPctInputRef,
      chargerKw: chargerKwInputRef,
      price: priceInputRef,
    };
    const firstInvalid = (Object.keys(inputs) as QuickSessionField[]).find(
      (field) => errors[field],
    );
    if (!firstInvalid) return;
    window.requestAnimationFrame(() => inputs[firstInvalid].current?.focus());
  };

  const handleStart = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (simulation || !selectedCar) return;
    const validation = validateQuickSessionInput({
      startPct,
      targetPct,
      chargerKw,
      price,
    });
    if (!validation.ok) {
      setCheckoutErrors(validation.errors);
      focusFirstCheckoutError(validation.errors);
      return;
    }

    setCheckoutErrors({});
    setSubmitting(true);
    try {
      const res = await startChargingSession({
        carId: selectedCar.id,
        startPercent: validation.value.startPercent,
        targetPercent: validation.value.targetPercent,
        pricePerKwh: validation.value.pricePerKwh,
        tariffType:
          manualTariffType === "auto"
            ? undefined
            : (manualTariffType as ChargingTariffType),
        providerType: manualProviderType,
        userProviderId: manualUserProviderId ?? undefined,
        chargerPowerKw: validation.value.chargerPowerKw,
        priceManuallyEdited: priceTouched,
      });
      if (!res.ok) {
        toast.error(t(quickSessionServerErrorKey(res.error)) as string);
        return;
      }

      void ensureNotificationsPermission()
        .then(() => ensurePushSubscription())
        .catch(() => undefined);
      setDialogOpen(false);
      toast.success(t("dashboard.started") as string);
      router.push(appPath(`/charging/${res.sessionId}`));
    } catch {
      toast.error(t("dashboard.sessionSaveError") as string);
    } finally {
      setSubmitting(false);
    }
  };

  const manualSelectionPrice = (
    providerType: ChargingProviderType,
    userProviderId: string | null,
    tariffTypeOrAuto: "auto" | ChargingTariffType,
    powerKwOverride?: number | null,
  ) => {
    const parsedPower =
      powerKwOverride != null
        ? powerKwOverride
        : parseDecimalInput(chargerKw);
    const powerKw =
      Number.isFinite(parsedPower) && parsedPower > 0
        ? parsedPower
        : (selectedCar?.default_charger_power_kw ?? 0);
    const tariffType =
      tariffTypeOrAuto === "auto"
        ? resolveTariffTypeByPower(powerKw)
        : tariffTypeOrAuto;
    return resolveTariffPrice(
      tariffType,
      {
        default_price_per_kwh: defaultPrice,
        home_price_per_kwh: homePricePerKwh,
        commercial_ac_price_per_kwh: commercialAcPricePerKwh,
        fast_dc_price_per_kwh: fastDcPricePerKwh,
      },
      providerType,
      userProviderId,
      userProviderMap,
    );
  };

  const openQuickSession = () => {
    if (!canStartSession) return;
    if (liveStartPct !== null) setStartPct(liveStartPct);
    const initialPrice = manualSelectionPrice("custom", null, "auto");
    setPrice(String(Number.isFinite(initialPrice) ? initialPrice : defaultPrice));
    setPriceTouched(false);
    setManualTariffType("auto");
    setManualProviderType("custom");
    setManualUserProviderId(null);
    setCheckoutErrors({});
    setDialogOpen(true);
  };

  const handleDialogOpenChange = (open: boolean) => {
    setDialogOpen(open);
    if (!open) setCheckoutErrors({});
  };

  const handleMainAction = async () => {
    if (simulation) return;
    if (!activeSession) {
      if (vehicleMode === "driving") {
        router.push(appPath("/vehicle"));
        return;
      }
      openQuickSession();
      return;
    }

    setStopping(true);
    const res = await stopChargingSession(activeSession.id);
    setStopping(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    await qc.invalidateQueries({ queryKey: queryKeys.sessions });
    toast.message(t("charging.saved") as string);
  };

  const mainButtonLabel =
    vehicleMode === "live_charging" && !activeSession
      ? (t("dashboard.trackCharge") as string)
      : vehicleMode === "driving"
        ? (t("dashboard.statusDriving") as string)
        : undefined;
  const autoChargeHint = showsAutoChargeHint(
    vehicleMode,
    Boolean(activeSession),
  );

  return (
    <div className="dashboard-page safe-bottom flex flex-col gap-5 px-4 pb-6 pt-5">
      <header className="dashboard-page-header flex items-center justify-between gap-4">
        <LogoFull className="dashboard-logo" />
        <BrandBadge className="hidden min-[380px]:inline-flex">
          {t("dashboard.fullControl")}
        </BrandBadge>
      </header>

      {isPageLoading ? <DashboardLoadingSkeleton /> : null}

      {!loadingCars && carsError ? (
        <Card className="voltflow-card border-border bg-transparent">
          <CardContent className="space-y-4 p-5">
            <p className="text-sm leading-6 text-muted-foreground">
              {t("dashboard.loadError")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                className="rounded-full"
                onClick={() => void refetchCars()}
              >
                {t("charging.checkAgain")}
              </Button>
              <Button asChild className="rounded-full">
                <Link href={appPath("/login?next=/dashboard")}>
                  {t("dashboard.signIn")}
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {!loadingCars && !carsError && cars && treatAsNoCar ? (
        <section className="voltflow-card p-5">
          <div className="flex items-start gap-3">
            <ChargingBolt className="size-10 shrink-0" aria-hidden />
            <div>
              <h1 className="font-heading text-2xl font-bold tracking-normal">
                {needsPairing
                  ? t("onboarding.reconnectBanner")
                  : t("dashboard.addEvTitle")}
              </h1>
              {needsPairing ? null : (
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  {t("dashboard.addEvBody")}
                </p>
              )}
              {vehicleConnection?.connected && cars.length === 0 ? (
                <p className="mt-2 text-sm leading-6 text-amber-700 dark:text-amber-300">
                  {t("charging.recovery.setupWarning")}
                </p>
              ) : null}
            </div>
          </div>

          <DemoWatermark className="mt-4">
            <div className="grid grid-cols-3 gap-2 rounded-2xl border border-border bg-white/[0.03] p-3">
              <div>
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  {t("dashboard.demoSoc")}
                </p>
                <p className="mt-0.5 font-heading text-lg font-bold tabular-nums">
                  82%
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  {t("dashboard.demoRange")}
                </p>
                <p className="mt-0.5 font-heading text-lg font-bold tabular-nums">
                  270 km
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  {t("dashboard.demoLastCharge")}
                </p>
                <p className="mt-0.5 font-heading text-lg font-bold tabular-nums">
                  12.4 kWh
                </p>
              </div>
            </div>
          </DemoWatermark>
          <p className="mt-2 text-center text-xs text-muted-foreground">
            {t("dashboard.demoExplainer")}
          </p>

          <Button
            asChild
            size="lg"
            className="mt-3 h-14 w-full rounded-full bg-[linear-gradient(90deg,#00E676_0%,#00D1FF_100%)] font-heading text-base font-bold text-[#06110B]"
          >
            <Link href={appPath(needsPairing ? "/onboarding" : "/cars/new")}>
              {needsPairing
                ? t("onboarding.connectCta")
                : t("dashboard.addVehicle")}
            </Link>
          </Button>
        </section>
      ) : null}

      {!isPageLoading &&
      !carsError &&
      cars &&
      cars.length > 0 &&
      !treatAsNoCar ? (
        <>
          <section className="dashboard-primary-card voltflow-card overflow-hidden p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  {t("dashboard.vehicle")}
                </p>
                <h1 className="mt-1 flex min-w-0 items-center gap-2 font-heading text-xl font-bold tracking-normal">
                  <span className="min-w-0 truncate">
                    {selectedCar?.name ?? "EV"}
                  </span>
                  <PremiumBadge compact />
                </h1>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <div
                  className={`rounded-full border border-border bg-white/[0.04] px-3 py-1.5 text-xs font-bold uppercase tracking-[0.14em] ${statusBadgeClass(vehicleMode)}`}
                >
                  {loadingSessions
                    ? (t("dashboard.syncing") as string)
                    : statusLabel}
                </div>
                {lastSeenLabel && !loadingSessions ? (
                  <p
                    className="text-right text-xs leading-4 text-muted-foreground"
                    suppressHydrationWarning
                  >
                    {t("dashboard.lastSeen", { value: lastSeenLabel })}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="mt-3 grid grid-cols-[116px_minmax(0,1fr)] items-stretch gap-3">
              <div>
                {selectedCarImage ? (
                  <div className="mb-1 flex h-12 w-[116px] items-center justify-center overflow-hidden">
                    <Image
                      src={selectedCarImage}
                      alt=""
                      aria-hidden="true"
                      width={2000}
                      height={780}
                      sizes="132px"
                      className="h-full w-full object-contain"
                      priority
                    />
                  </div>
                ) : null}
                {/* The badge anchors to the ring, not to the grid cell — the cell
                    stretches to the tallest column (the park calculator), which would
                    otherwise drop the badge far below the circle. */}
                <div className="relative pb-9">
                  <BatteryRing
                    percent={currentPercent}
                    charging={
                      vehicleMode === "app_charging" ||
                      vehicleMode === "live_charging"
                    }
                    size="compact"
                    displayMode={ringDisplay}
                    energyKwh={availableKwh}
                    toggleAriaLabel={ringToggleAriaLabel}
                    onToggleDisplay={() =>
                      setRingDisplay((mode) =>
                        mode === "percent" ? "energy" : "percent",
                      )
                    }
                  />
                  <RangeBadge
                    value={rangeDetail}
                    explanation={rangeExplanation ?? undefined}
                    onExplain={() => {
                      if (rangeExplanation)
                        setOpenMetric(rangeExplanation.metricKey);
                    }}
                    onReserve={
                      selectedCar && !simulation ? () => setReserveEditorOpen(true) : undefined
                    }
                  />
                </div>
              </div>
              {/* Centred, not top-aligned: in the charging modes the right column is
                  only one or two stat tiles against a much taller ring, which left a
                  large dead gap underneath them. */}
              <div className="flex min-w-0 flex-col justify-center gap-3">
                {cars.length > 1 ? (
                  <Select
                    items={cars.map((car) => ({
                      value: car.id,
                      label: car.name,
                    }))}
                    value={selectedCar?.id}
                    onValueChange={(value) => setSelectedCarId(value)}
                  >
                    <SelectTrigger className="h-10 rounded-xl border-border bg-[#12151C]/70 text-sm">
                      <SelectValue
                        placeholder={t("dashboard.chooseCar") as string}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {cars.map((car) => (
                        <SelectItem key={car.id} value={car.id}>
                          <div className="flex flex-col text-left leading-tight">
                            <span className="font-medium">{car.name}</span>
                            <span className="text-muted-foreground text-xs">
                              {t("dashboard.pack", {
                                battery: car.battery_capacity_kwh,
                                power: car.default_charger_power_kw,
                              })}
                            </span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}

                <div className="text-xs">
                  {drivingStats ? (
                    <DrivingStatsGrid
                      items={[
                        {
                          label: t("dashboard.driveAvgSpeed") as string,
                          ...drivingStatParts(
                            drivingStats.avgSpeedKmh,
                            0,
                            "km/h",
                          ),
                          accent: "cyan",
                        },
                        {
                          label: t("dashboard.driveConsumption") as string,
                          ...drivingStatParts(
                            drivingStats.consumptionKwh100,
                            1,
                            "kWh/100",
                          ),
                        },
                        {
                          label: t("dashboard.driveDistance") as string,
                          ...drivingStatParts(drivingStats.distanceKm, 1, "km"),
                        },
                        {
                          label: t("dashboard.driveRegen") as string,
                          ...drivingStatParts(drivingStats.regenKwh, 2, "kWh"),
                          accent: "green",
                        },
                      ]}
                    />
                  ) : showParkEstimate && showDeferredDetails ? (
                    <ParkChargeEstimatePanel
                      currency={currency}
                      estimatePowerKw={estimatePowerKw}
                      estimateProviderType={estimateProviderType}
                      estimateUserProviderId={estimateUserProviderId}
                      estimateTariffType={estimateTariffType}
                      homeChargerPowerKw={selectedCar?.default_charger_power_kw}
                      locale={locale}
                      parkEstimate={parkEstimate}
                      setEstimatePowerKw={(value) => {
                        setEstimatePowerTouched(true);
                        setEstimatePowerKw(value);
                        if (!simulation) setParkEstimatePrefs({
                          parkEstimatePowerKw: value,
                          parkEstimatePowerTouched: true,
                        });
                      }}
                      setEstimateProviderType={(value) => {
                        setEstimateProviderTouched(true);
                        setEstimateProviderType(value);
                        if (!simulation) setParkEstimatePrefs({
                          parkEstimateProviderType: value,
                          parkEstimateProviderTouched: true,
                        });
                      }}
                      setEstimateUserProviderId={(value) => {
                        setEstimateUserProviderId(value);
                        if (!simulation) setParkEstimatePrefs({
                          parkEstimateUserProviderId: value,
                        });
                      }}
                      setEstimateTariffType={(value) => {
                        setEstimateTariffTouched(true);
                        setEstimateTariffType(value);
                        if (!simulation) setParkEstimatePrefs({
                          parkEstimateTariffType: value,
                          parkEstimateTariffTouched: true,
                        });
                      }}
                      t={(key, values) => String(t(key, values))}
                      allProviderOptions={allProviderOptions}
                      parseProviderSelectValue={parseProviderSelectValue}
                      explanations={parkExplanations}
                      onExplain={(explanation) =>
                        setOpenMetric(explanation.metricKey)
                      }
                    />
                  ) : activeChargingStats ? (
                    <div className="grid grid-cols-2 gap-2">
                      <DashboardChargingProgressTile
                        timeLeftLabel={
                          t("dashboard.chargingTimeLeft") as string
                        }
                        timeLeft={activeChargingStats.timeLeft}
                        endsAtLabel={t("dashboard.chargingEndsAt") as string}
                        endsAt={
                          formatChargingEndTime({
                            nowMs,
                            timeLeftSeconds:
                              activeChargingStats.timeLeftSeconds,
                            locale,
                            tomorrowLabel: t(
                              "dashboard.chargingEndsTomorrow",
                            ) as string,
                          }) ?? "—"
                        }
                        timeExplanation={activeExplanations?.time}
                        onExplain={(explanation) =>
                          setOpenMetric(explanation.metricKey)
                        }
                      />
                      <DashboardStatTile
                        label={t("dashboard.chargingCostToFull") as string}
                        value={
                          activeChargingStats.costToFull != null ? (
                            <CurrencyAmount
                              currency={currency}
                              value={activeChargingStats.costToFull}
                              locale={locale}
                            />
                          ) : (
                            "—"
                          )
                        }
                        explanation={activeExplanations?.cost}
                        onExplain={(explanation) =>
                          setOpenMetric(explanation.metricKey)
                        }
                        buttonRef={tariffTileRef}
                        dialogLabel={t("charging.tariff.edit") as string}
                        onClick={
                          activeSession
                            ? () => setTariffSessionId(activeSession.id)
                            : undefined
                        }
                      />
                      <DashboardStatTile
                        label={t("dashboard.packShort") as string}
                        value={
                          <span className="flex flex-col leading-tight">
                            <span className="whitespace-nowrap">
                              {activeChargingStats.packValue.replace(
                                /\s+kWh$/,
                                "",
                              )}
                            </span>
                            <span className="text-sm text-muted-foreground">
                              kWh
                            </span>
                          </span>
                        }
                      />
                      <DashboardStatTile
                        label={t("dashboard.chargerShort") as string}
                        value={
                          <span className="whitespace-nowrap">
                            {chargingTileLabel}
                          </span>
                        }
                        onClick={activeSession && !simulation ? () => router.push(appPath(`/charging/${activeSession.id}`)) : undefined}
                      />
                    </div>
                  ) : (
                    <div
                      className={cn(
                        "grid gap-2",
                        isChargingMode ? "grid-cols-2" : "grid-cols-1",
                      )}
                    >
                      <DashboardStatTile
                        label={t("dashboard.packShort") as string}
                        value={packTileValue}
                      />
                      {isChargingMode ? (
                        <DashboardStatTile
                          label={t("dashboard.chargerShort") as string}
                          value={
                            <span className="whitespace-nowrap">
                              {chargingTileLabel}
                            </span>
                          }
                          onClick={activeSession && !simulation ? () => router.push(appPath(`/charging/${activeSession.id}`)) : undefined}
                        />
                      ) : null}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {autoChargeHint ? (
              <div className="mt-4 flex flex-col items-center gap-2 rounded-2xl border border-[var(--voltflow-cyan)]/25 bg-[var(--voltflow-cyan)]/5 px-4 py-3 text-center">
                <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Zap
                    className="size-4 shrink-0 text-[var(--voltflow-cyan)]"
                    aria-hidden
                  />
                  {t("dashboard.autoChargeHint")}
                </p>
                <button
                  type="button"
                  disabled={Boolean(simulation) || !selectedCar}
                  onClick={() => void handleMainAction()}
                  className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground disabled:opacity-55"
                >
                  {t("dashboard.startChargingManually")}
                </button>
              </div>
            ) : !hasLiveChargingData ? (
              <div className="mt-4 grid gap-2">
                <ChargingActionButton
                  status={actionButtonStatus}
                  disabled={Boolean(simulation) || !selectedCar || stopping}
                  loading={stopping}
                  labels={{
                    start:
                      mainButtonLabel ??
                      (t("dashboard.startCharging") as string),
                    stop: t("charging.stop") as string,
                    syncing: t("dashboard.syncing") as string,
                    driving: t("dashboard.statusDriving") as string,
                  }}
                  onClick={() => void handleMainAction()}
                />
              </div>
            ) : null}
          </section>

          {showDeferredDetails ? (
            <DashboardDeferredSummaries
              appPath={appPath}
              latestSession={latestSession}
              latestTrip={latestTrip}
              loadingTrips={loadingTrips}
              locale={locale}
              t={(key, values) => String(t(key, values))}
            />
          ) : (
            <section
              className="dashboard-summary-grid grid grid-cols-2 gap-2"
              aria-hidden
            >
              <Skeleton className="h-[92px] rounded-2xl" />
              <Skeleton className="h-[92px] rounded-2xl" />
            </section>
          )}

          {showWalkToCar ? (
            <section className="flex flex-col items-center gap-1.5">
              <Button asChild variant="outline" className="w-full rounded-full">
                <a
                  href={walkToCarHref as string}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("dashboard.walkToCar")}
                </a>
              </Button>
              {walkToCarCaption ? (
                <p
                  className="text-center text-xs text-muted-foreground"
                  suppressHydrationWarning
                >
                  {walkToCarCaption}
                </p>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}

      <Dialog open={dialogOpen} onOpenChange={handleDialogOpenChange}>
        <DialogContent className="gap-6 rounded-[1.75rem] border-border bg-card">
          <DialogHeader>
            <DialogTitle className="font-heading text-xl">
              {t("dashboard.quickSession")}
            </DialogTitle>
            <p className="text-muted-foreground text-base">
              {t("dashboard.quickSessionBody")}
            </p>
          </DialogHeader>
          <form className="space-y-4" onSubmit={handleStart} noValidate>
            <div className="space-y-2">
              <Label htmlFor="start-pct">{t("dashboard.currentCharge")}</Label>
              <Input
                id="start-pct"
                ref={startPctInputRef}
                inputMode="numeric"
                pattern="[0-9]*"
                min={0}
                max={99}
                step="1"
                type="number"
                value={startPct}
                onChange={(e) => {
                  setStartPct(e.target.value);
                  clearCheckoutError("startPct");
                }}
                aria-invalid={checkoutErrors.startPct || undefined}
                aria-describedby={
                  checkoutErrors.startPct ? "start-pct-error" : undefined
                }
                className="h-[52px] rounded-xl text-lg"
              />
              {checkoutErrors.startPct ? (
                <p id="start-pct-error" className="text-sm text-destructive">
                  {t("dashboard.startChargeError")}
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="target-pct">{t("dashboard.targetCharge")}</Label>
              <Input
                id="target-pct"
                ref={targetPctInputRef}
                inputMode="numeric"
                pattern="[0-9]*"
                type="number"
                value={targetPct}
                min={1}
                max={100}
                step="1"
                onChange={(e) => {
                  setTargetPct(e.target.value);
                  clearCheckoutError("targetPct");
                }}
                aria-invalid={checkoutErrors.targetPct || undefined}
                aria-describedby={
                  checkoutErrors.targetPct ? "target-pct-error" : undefined
                }
                className="h-[52px] rounded-xl text-lg"
              />
              {checkoutErrors.targetPct ? (
                <p id="target-pct-error" className="text-sm text-destructive">
                  {t("dashboard.targetChargeError")}
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="charger-kw">{t("dashboard.powerOverride")}</Label>
              <Input
                id="charger-kw"
                ref={chargerKwInputRef}
                placeholder={
                  t("dashboard.defaultPower", {
                    power: selectedCar?.default_charger_power_kw ?? "--",
                  }) as string
                }
                type="text"
                inputMode="decimal"
                pattern="[0-9]*[,.]?[0-9]*"
                step="0.1"
                value={chargerKw}
                onChange={(e) => {
                  setChargerKw(e.target.value);
                  clearCheckoutError("chargerKw");
                  if (!priceTouched) {
                    const parsedPower = parseDecimalInput(e.target.value);
                    const nextPrice = manualSelectionPrice(
                      manualProviderType,
                      manualUserProviderId,
                      manualTariffType,
                      Number.isFinite(parsedPower) && parsedPower > 0
                        ? parsedPower
                        : null,
                    );
                    if (Number.isFinite(nextPrice)) setPrice(String(nextPrice));
                  }
                }}
                aria-invalid={checkoutErrors.chargerKw || undefined}
                aria-describedby={
                  checkoutErrors.chargerKw ? "charger-kw-error" : undefined
                }
                className="h-[52px] rounded-xl text-lg"
              />
              {checkoutErrors.chargerKw ? (
                <p id="charger-kw-error" className="text-sm text-destructive">
                  {t("dashboard.powerOverrideError")}
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="session-provider-type">
                {t("dashboard.manualProvider")}
              </Label>
              <Select
                value={
                  manualUserProviderId
                    ? `up_${manualUserProviderId}`
                    : manualProviderType
                }
                onValueChange={(value) => {
                  const parsed = parseProviderSelectValue(value);
                  setManualProviderType(parsed.providerType);
                  setManualUserProviderId(parsed.userProviderId);
                  if (!priceTouched) {
                    const nextPrice = manualSelectionPrice(
                      parsed.providerType,
                      parsed.userProviderId,
                      manualTariffType,
                    );
                    if (Number.isFinite(nextPrice)) setPrice(String(nextPrice));
                  }
                }}
                items={allProviderOptions.map((item) => ({
                  value: item.value,
                  label: item.label,
                }))}
              >
                <SelectTrigger
                  id="session-provider-type"
                  className="h-[52px] rounded-xl text-lg"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {allProviderOptions.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="session-tariff-type">
                {t("dashboard.manualTariffType")}
              </Label>
              <Select
                value={manualTariffType}
                onValueChange={(value) => {
                  const nextTariffType = value as "auto" | ChargingTariffType;
                  setManualTariffType(nextTariffType);
                  if (!priceTouched) {
                    const nextPrice = manualSelectionPrice(
                      manualProviderType,
                      manualUserProviderId,
                      nextTariffType,
                    );
                    if (Number.isFinite(nextPrice)) setPrice(String(nextPrice));
                  }
                }}
                items={[
                  { value: "auto", label: t("dashboard.manualTariffAuto") },
                  { value: "home", label: t("dashboard.manualTariffHome") },
                  {
                    value: "commercial_ac",
                    label: t("dashboard.manualTariffCommercialAc"),
                  },
                  {
                    value: "fast_dc",
                    label: t("dashboard.manualTariffFastDc"),
                  },
                ]}
              >
                <SelectTrigger
                  id="session-tariff-type"
                  className="h-[52px] rounded-xl text-lg"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">
                    {t("dashboard.manualTariffAuto")}
                  </SelectItem>
                  <SelectItem value="home">
                    {t("dashboard.manualTariffHome")}
                  </SelectItem>
                  <SelectItem value="commercial_ac">
                    {t("dashboard.manualTariffCommercialAc")}
                  </SelectItem>
                  <SelectItem value="fast_dc">
                    {t("dashboard.manualTariffFastDc")}
                  </SelectItem>
                </SelectContent>
              </Select>
              {manualTariffType === "auto" ? (
                <p className="text-muted-foreground text-xs">
                  {t("dashboard.manualTariffAutoHelp")}
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="energy-price">
                {currencyTextWithIcon(
                  t("dashboard.price", {
                    currency: currencySymbols[currency],
                  }) as string,
                  currency,
                )}
              </Label>
              <Input
                id="energy-price"
                ref={priceInputRef}
                type="text"
                inputMode="decimal"
                pattern="[0-9]*[,.]?[0-9]*"
                step="any"
                value={price}
                onChange={(e) => {
                  setPrice(e.target.value);
                  setPriceTouched(true);
                  clearCheckoutError("price");
                }}
                aria-invalid={checkoutErrors.price || undefined}
                aria-describedby={
                  checkoutErrors.price ? "energy-price-error" : undefined
                }
                className="h-[52px] rounded-xl text-lg"
              />
              <p className="text-muted-foreground text-xs">
                {t("dashboard.priceHelp")}
              </p>
              {checkoutErrors.price ? (
                <p id="energy-price-error" className="text-sm text-destructive">
                  {t("dashboard.priceError")}
                </p>
              ) : null}
            </div>
            <DialogFooter className="flex gap-3 sm:flex-col">
              <Button
                type="button"
                variant="outline"
                className="min-h-[48px] rounded-full border-white/25"
                onClick={() => setDialogOpen(false)}
              >
                {t("common.later")}
              </Button>
              <Button
                type="submit"
                className="min-h-[52px] flex-1 rounded-full bg-[linear-gradient(90deg,#00E676_0%,#00D1FF_100%)] text-base font-semibold text-[#06110B] hover:brightness-110"
                disabled={submitting || !selectedCar}
              >
                {submitting
                  ? t("dashboard.starting")
                  : t("dashboard.startSession")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={reserveEditorOpen} onOpenChange={setReserveEditorOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {t("settings.rangeReserve.label")} — {selectedCar?.name ?? ""}
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-5 gap-2">
            {rangeReserveSteps.map((step) => (
              <Button
                key={step}
                type="button"
                size="sm"
                variant={
                  (selectedCar?.range_reserve_soc_percent ?? 0) === step
                    ? "default"
                    : "secondary"
                }
                className="rounded-full tabular-nums"
                onClick={() => void handleReserveSelect(step)}
              >
                {step}%
              </Button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            {t("settings.rangeReserve.help")}
          </p>
        </DialogContent>
      </Dialog>
      <Sheet
        open={Boolean(tariffSession)}
        onOpenChange={(open) => {
          if (!open && !savingTariff) setTariffSessionId(null);
        }}
      >
        <SheetContent
          side="bottom"
          showCloseButton={false}
          finalFocus={tariffTileRef}
          className="voltflow-card safe-bottom mx-auto max-h-[85dvh] max-w-lg overflow-y-auto rounded-b-none rounded-t-2xl px-4 pb-5 pt-4 motion-reduce:transition-none"
        >
          <SheetTitle className="text-lg">{t("charging.tariff.whileCharging")}</SheetTitle>
          {tariffSession ? (
            <ChargingSessionTariffForm
              key={tariffSession.id}
              session={tariffSession}
              previewSave={simulation?.saveTariff}
              onCancel={() => setTariffSessionId(null)}
              onSaved={() => setTariffSessionId(null)}
              onSavingChange={setSavingTariff}
            />
          ) : null}
        </SheetContent>
      </Sheet>
      <MetricExplainerSheet
        open={openMetric != null}
        onOpenChange={(open) => {
          if (!open) setOpenMetric(null);
        }}
        explanation={selectedExplanation ?? rangeExplanation}
        nowMs={nowMs}
        carPromise={carPromiseExplain}
      />
    </div>
  );
}
