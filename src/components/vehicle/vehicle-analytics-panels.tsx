"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";

import { AnalyticsDayView } from "@/components/vehicle/analytics-day-view";
import { ChargeDeltaTrendChart } from "@/components/vehicle/charge-delta-trend-chart";
import { ChargingSessionsComparison } from "@/features/charging/_ui/charging-power-temperature-chart";
import { AuxVoltageTrendChart } from "@/components/vehicle/aux-voltage-trend-chart";
import { HistoryDaySummaryCard } from "@/components/history/history-day-summary-card";
import {
  AnalyticsSummaryStats,
  AnalyticsSummaryStatsLoading,
  PhantomDrainBarChart,
  TelemetryBarChart,
  TempConsumptionBarChart,
  useAnalyticsBarCharts,
  useChargingBarCharts,
} from "@/components/vehicle/telemetry-analytics-charts";
import { RouteInsightsSection } from "@/components/vehicle/route-insights-section";
import { RouteMap } from "@/components/vehicle/vehicle-route-map";
import { TelemetryHistoryCharts } from "@/components/vehicle/vehicle-telemetry-visualizations";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useVoltflowMateLiveQuery } from "@/hooks/use-voltflowmate-live-query";
import { useCarsQuery } from "@/hooks/use-cars-query";
import { useAuxVoltageHistoryQuery } from "@/hooks/use-aux-voltage-history-query";
import { useVoltflowMateSohHistoryQuery } from "@/hooks/use-voltflowmate-soh-history-query";
import { resolveSohPanelState } from "@/lib/soh-panel-state";
import { resolveAnalyticsPanelState } from "@/lib/analytics-panel-state";
import { readAnalyticsResponse } from "@/lib/analytics-request";
import { shouldEnableDeferredAnalyticsQuery } from "@/lib/analytics-query-scheduling";
import { useVoltflowMateTelemetryHistoryQuery } from "@/hooks/use-voltflowmate-telemetry-history-query";
import { PremiumFeatureGate } from "@/components/premium/premium-feature-gate";
import type { TelemetryHistoryPoint } from "@/lib/voltflowmate/telemetry-history";
import { useTranslation } from "@/hooks/use-translation";
import { buildChargeDeltaTrend } from "@/lib/voltflowmate/charge-delta-trend";
import { buildBatteryConsistencySummary } from "@/lib/voltflowmate/battery-consistency";
import {
  computeAuxVoltageBaseline,
  AUX_MIN_RESTING_DAYS,
} from "@/lib/voltflowmate/aux-voltage-baseline";
import {
  normalizeAuxVoltage,
  resolveAuxTrendWindow,
} from "@/lib/voltflowmate/aux-voltage-history";
import {
  buildAnalyticsSummary,
  consumptionByOutsideTemp,
} from "@/lib/voltflowmate/telemetry-buckets";
import { computeHistoryPeriodSummary } from "@/lib/history-day-summary";
import {
  analyticsRangeAnchorForCurrentDate,
  isoWeekValueFromDate,
  isoWeekValueToAnchorDate,
  localCalendarDate,
  parseAnalyticsRange,
  resolveTelemetryWindow,
  snapAnchorDateForRange,
  monthValueToAnchorDate,
  quarterValueFromDate,
  quarterValueToAnchorDate,
  yearValueFromDate,
  yearValueToAnchorDate,
  type TelemetryHistoryRange,
} from "@/lib/voltflowmate/telemetry-ranges";
import type { RouteInsightsResult } from "@/lib/voltflowmate/route-insights";
import type { RangePredictionReport } from "@/lib/voltflowmate/range-prediction-grading";
import { useAppPreferences } from "@/stores/use-app-preferences";
import { devFetch, isDevAppRoute, withDevApiParams } from "@/lib/dev/dev-fetch";
import {
  formatCurrencyAmount,
  type Locale,
  type TranslationKey,
} from "@/lib/i18n";
import type {
  VoltflowMateTripRow,
  VoltflowMateTripTrackPointRow,
  ChargingSessionRow,
} from "@/types/database";
import type { PhantomDrainNight } from "@/lib/voltflowmate/phantom-drain";
import {
  auxLowVoltage,
  resolveAuxBatteryChemistry,
} from "@/lib/vehicle/aux-battery-chemistry";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { Check, GripVertical } from "lucide-react";

import { AnalyticsSortableCard } from "@/components/vehicle/analytics-sortable-card";
import { useProfileQuery } from "@/hooks/use-profile-query";
import { useUpdateProfile } from "@/hooks/use-update-profile";
import {
  DEFAULT_ANALYTICS_CARD_ORDER,
  loadStoredCardOrder,
  normalizeCardOrder,
  storeCardOrderLocally,
  type AnalyticsCardId,
} from "@/lib/analytics-card-order";

const HISTORY_RANGES: TelemetryHistoryRange[] = [
  "day",
  "week",
  "month",
  "quarter",
  "year",
];

type Translator = (
  key: TranslationKey,
  values?: Record<string, string | number>,
) => string;

type PeriodTripRow = VoltflowMateTripRow & { outside_temp_avg?: number | null };

const EMPTY_PERIOD_TRIPS: PeriodTripRow[] = [];
const EMPTY_PERIOD_SESSIONS: ChargingSessionRow[] = [];
const EMPTY_HISTORY_POINTS: TelemetryHistoryPoint[] = [];
const EMPTY_AUX_DAILY_POINTS: import("@/lib/voltflowmate/aux-voltage-history").AuxVoltageDailyPoint[] =
  [];

const BATTERY_HEALTH_STATUS_KEY: Record<
  import("@/lib/voltflowmate/battery-consistency").ConsistencyStatus,
  TranslationKey
> = {
  excellent: "vehicle.analytics.batteryHealthStatusExcellent",
  good: "vehicle.analytics.batteryHealthStatusGood",
  watch: "vehicle.analytics.batteryHealthStatusWatch",
  poor: "vehicle.analytics.batteryHealthStatusPoor",
  insufficient_data: "vehicle.analytics.batteryHealthStatusInsufficientData",
};

const BATTERY_HEALTH_TREND_KEY: Record<
  import("@/lib/voltflowmate/battery-consistency").ConsistencyTrend,
  TranslationKey
> = {
  improving: "vehicle.analytics.batteryHealthTrendImproving",
  stable: "vehicle.analytics.batteryHealthTrendStable",
  worsening: "vehicle.analytics.batteryHealthTrendWorsening",
  insufficient_data: "vehicle.analytics.batteryHealthTrendInsufficientData",
};

function fmt(value: number | null | undefined, digits = 1) {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toFixed(digits)
    : "—";
}

function parseInitialAnchorDate(
  range: TelemetryHistoryRange,
  dateParam: string | null,
) {
  if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
    return snapAnchorDateForRange(range, dateParam);
  }
  return snapAnchorDateForRange(range, localCalendarDate());
}

async function fetchAnalytics<T>(path: string): Promise<T> {
  const response = isDevAppRoute()
    ? await devFetch(path)
    : await fetch(path, { cache: "no-store" });
  return readAnalyticsResponse<T>(response);
}

function useDeferredAnalyticsSection(criticalQueriesSettled: boolean) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [nearViewport, setNearViewport] = useState(false);

  useEffect(() => {
    if (nearViewport) return;
    const section = sectionRef.current;
    if (!section) return;

    if (typeof IntersectionObserver === "undefined") {
      const timeout = window.setTimeout(() => setNearViewport(true), 0);
      return () => window.clearTimeout(timeout);
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setNearViewport(true);
        observer.disconnect();
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, [nearViewport]);

  return [
    sectionRef,
    shouldEnableDeferredAnalyticsQuery({
      criticalQueriesSettled,
      nearViewport,
    }),
  ] as const;
}

function AnalyticsLoadError({
  message,
  retrying,
  onRetry,
}: {
  message: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-2xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
      <p className="text-destructive">{message}</p>
      <button
        type="button"
        className="mt-3 rounded-full border border-border px-3 py-1.5 font-semibold text-foreground transition hover:border-primary/40 disabled:opacity-50"
        disabled={retrying}
        onClick={onRetry}
      >
        {t("vehicle.analytics.retry")}
      </button>
    </div>
  );
}

const anchorSelectClassName =
  "h-8 min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30";

const MONTH_NAMES_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function isoWeekPartsFromDate(dateStr: string) {
  const match = /^(\d{4})-W(\d{2})$/.exec(isoWeekValueFromDate(dateStr));
  if (!match) {
    return {
      year: new Date().getUTCFullYear(),
      week: 1,
    };
  }
  return {
    year: Number(match[1]),
    week: Number(match[2]),
  };
}

function isoWeeksInYear(year: number) {
  const dec28 = new Date(Date.UTC(year, 11, 28)).toISOString().slice(0, 10);
  const match = /^(\d{4})-W(\d{2})$/.exec(isoWeekValueFromDate(dec28));
  return match ? Number(match[2]) : 52;
}

function subscribeToBrowserCapability() { return () => {}; }

function browserSupportsWeekInput() {
  const input = document.createElement("input");
  input.setAttribute("type", "week");
  return input.type === "week";
}

function AnalyticsRangeAnchorPicker({
  range,
  anchorDate,
  onAnchorDateChange,
  tx,
}: {
  range: TelemetryHistoryRange;
  anchorDate: string;
  onAnchorDateChange: (value: string) => void;
  tx: Translator;
}) {
  const supportsWeekInput = useSyncExternalStore(
    subscribeToBrowserCapability,
    browserSupportsWeekInput,
    () => true,
  );
  const monthYear = anchorDate
    ? Number(anchorDate.slice(0, 4))
    : new Date().getUTCFullYear();
  const monthNum = anchorDate
    ? Number(anchorDate.slice(5, 7))
    : new Date().getUTCMonth() + 1;
  const weekParts = useMemo(
    () => isoWeekPartsFromDate(anchorDate),
    [anchorDate],
  );
  const weekCount = useMemo(
    () => isoWeeksInYear(weekParts.year),
    [weekParts.year],
  );

  const quarterPickerValue = useMemo(
    () => quarterValueFromDate(anchorDate),
    [anchorDate],
  );
  const yearPickerValue = useMemo(
    () => yearValueFromDate(anchorDate),
    [anchorDate],
  );

  const quarterMatch = /^(\d{4})-Q([1-4])$/.exec(quarterPickerValue);
  const quarterYear = quarterMatch
    ? Number(quarterMatch[1])
    : new Date().getUTCFullYear();
  const quarterNum = quarterMatch ? Number(quarterMatch[2]) : 1;

  const labelKey =
    range === "week"
      ? "vehicle.analytics.anchorWeek"
      : range === "month"
        ? "vehicle.analytics.anchorMonth"
        : range === "quarter"
          ? "vehicle.analytics.anchorQuarter"
          : range === "year"
            ? "vehicle.analytics.anchorYear"
            : "vehicle.trips.date";

  return (
    <label className="mt-4 grid gap-1 text-sm text-muted-foreground">
      {tx(labelKey)}
      {range === "week" ? (
        supportsWeekInput ? (
          <Input
            type="week"
            value={isoWeekValueFromDate(anchorDate)}
            onChange={(event) =>
              onAnchorDateChange(isoWeekValueToAnchorDate(event.target.value))
            }
            className="w-44"
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            <select
              value={weekParts.week}
              onChange={(event) =>
                onAnchorDateChange(
                  isoWeekValueToAnchorDate(
                    `${weekParts.year}-W${pad2(Number(event.target.value))}`,
                  ),
                )
              }
              className={`${anchorSelectClassName} w-28`}
              aria-label={tx("vehicle.analytics.anchorWeek")}
            >
              {Array.from({ length: weekCount }, (_, i) => i + 1).map(
                (week) => (
                  <option key={week} value={week}>
                    {`W${pad2(week)}`}
                  </option>
                ),
              )}
            </select>
            <Input
              type="number"
              min={2018}
              max={2100}
              value={weekParts.year}
              onChange={(event) =>
                onAnchorDateChange(
                  isoWeekValueToAnchorDate(
                    `${event.target.value}-W${pad2(Math.min(weekParts.week, isoWeeksInYear(Number(event.target.value))))}`,
                  ),
                )
              }
              className="w-28"
              aria-label={tx("vehicle.analytics.anchorYear")}
            />
          </div>
        )
      ) : range === "month" ? (
        // type="month" unsupported on iOS — use select + year number like quarter
        <div className="flex flex-wrap gap-2">
          <select
            value={monthNum}
            onChange={(event) =>
              onAnchorDateChange(
                monthValueToAnchorDate(
                  `${monthYear}-${String(event.target.value).padStart(2, "0")}`,
                ),
              )
            }
            className={`${anchorSelectClassName} w-36`}
            aria-label={tx("vehicle.analytics.anchorMonth")}
          >
            {MONTH_NAMES_EN.map((name, i) => (
              <option key={i} value={i + 1}>
                {name}
              </option>
            ))}
          </select>
          <Input
            type="number"
            min={2018}
            max={2100}
            value={monthYear}
            onChange={(event) =>
              onAnchorDateChange(
                monthValueToAnchorDate(
                  `${event.target.value}-${String(monthNum).padStart(2, "0")}`,
                ),
              )
            }
            className="w-28"
            aria-label={tx("vehicle.analytics.anchorYear")}
          />
        </div>
      ) : range === "quarter" ? (
        <div className="flex flex-wrap gap-2">
          <select
            value={quarterNum}
            onChange={(event) =>
              onAnchorDateChange(
                quarterValueToAnchorDate(
                  `${quarterYear}-Q${event.target.value}`,
                ),
              )
            }
            className={`${anchorSelectClassName} w-24`}
            aria-label={tx("vehicle.analytics.anchorQuarter")}
          >
            <option value={1}>Q1</option>
            <option value={2}>Q2</option>
            <option value={3}>Q3</option>
            <option value={4}>Q4</option>
          </select>
          <Input
            type="number"
            min={2018}
            max={2100}
            value={quarterYear}
            onChange={(event) =>
              onAnchorDateChange(
                quarterValueToAnchorDate(
                  `${event.target.value}-Q${quarterNum}`,
                ),
              )
            }
            className="w-28"
            aria-label={tx("vehicle.analytics.anchorYear")}
          />
        </div>
      ) : range === "year" ? (
        <Input
          type="number"
          min={2018}
          max={2100}
          value={yearPickerValue}
          onChange={(event) =>
            onAnchorDateChange(yearValueToAnchorDate(event.target.value))
          }
          className="w-28"
        />
      ) : (
        <Input
          type="date"
          value={anchorDate}
          onChange={(event) => onAnchorDateChange(event.target.value)}
          className="w-44"
        />
      )}
    </label>
  );
}

export function VehicleAnalyticsPanels({
  vehicleId,
  initialRange = null,
  initialDate = null,
  onAnalyticsStateChange,
}: {
  vehicleId: string;
  initialRange?: TelemetryHistoryRange | null;
  initialDate?: string | null;
  onAnalyticsStateChange?: (state: {
    range: TelemetryHistoryRange;
    date: string;
  }) => void;
}) {
  const { locale, t } = useTranslation();
  const tx = t as Translator;
  const currency = useAppPreferences((state) => state.currency);
  const { data: carsResult } = useCarsQuery();
  const car = carsResult?.cars.find(
    (candidate) => candidate.vehicle_alias === vehicleId,
  );
  const auxBatteryChemistry = resolveAuxBatteryChemistry(
    car?.battery_chemistry,
    car?.model_generation,
  );

  const formatMoney = (value: number | null | undefined, digits = 2) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return "—";
    return formatCurrencyAmount(currency, value, locale as Locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  };

  const [historyRange, setHistoryRange] = useState<TelemetryHistoryRange>(() =>
    initialRange ? parseAnalyticsRange(initialRange) : "day",
  );
  const [anchorDate, setAnchorDate] = useState(() =>
    parseInitialAnchorDate(
      initialRange ? parseAnalyticsRange(initialRange) : "day",
      initialDate,
    ),
  );

  const [previousInitial, setPreviousInitial] = useState({ initialRange, initialDate });
  if (previousInitial.initialRange !== initialRange || previousInitial.initialDate !== initialDate) {
    setPreviousInitial({ initialRange, initialDate });
    if (initialRange != null || initialDate != null) {
      const range = parseAnalyticsRange(initialRange);
      setHistoryRange(range);
      setAnchorDate(parseInitialAnchorDate(range, initialDate));
    }
  }

  const notifyState = useCallback(
    (range: TelemetryHistoryRange, date: string) => {
      onAnalyticsStateChange?.({ range, date });
    },
    [onAnalyticsStateChange],
  );

  const { data: liveRows = [] } = useVoltflowMateLiveQuery();
  const currentOutsideTemp =
    liveRows.find((row) => row.vehicle_id === vehicleId)?.telemetry
      .outside_temp_c ?? null;

  const historyQuery = useVoltflowMateTelemetryHistoryQuery({
    range: historyRange,
    anchorDate,
    vehicleId,
  });

  const telemetryWindow = useMemo(
    () => resolveTelemetryWindow(historyRange, anchorDate),
    [historyRange, anchorDate],
  );

  const isDayRange = historyRange === "day";

  const auxFetchFrom = useMemo(() => {
    const baselineFrom = new Date(Date.parse(telemetryWindow.to));
    baselineFrom.setUTCDate(baselineFrom.getUTCDate() - 89);
    return Date.parse(telemetryWindow.from) < baselineFrom.getTime()
      ? telemetryWindow.from
      : baselineFrom.toISOString();
  }, [telemetryWindow.from, telemetryWindow.to]);
  const auxVoltageQuery = useAuxVoltageHistoryQuery({
    vehicleId,
    from: auxFetchFrom,
    to: telemetryWindow.to,
    enabled: !isDayRange,
  });
  const retentionQuery = useQuery({
    queryKey: ["vehicle-retention-status"],
    queryFn: () =>
      fetchAnalytics<{ isPremium: boolean; retentionDays: number | null }>(
        "/api/vehicle/retention-status",
      ),
    staleTime: 5 * 60_000,
  });

  const periodOverviewQuery = useQuery({
    queryKey: [
      "vehicle-analytics",
      "period-overview",
      historyRange,
      anchorDate,
      vehicleId,
    ],
    queryFn: () => {
      const params = new URLSearchParams({
        type: "period-overview",
        from: telemetryWindow.from,
        to: telemetryWindow.to,
        vehicle_id: vehicleId,
      });
      if (isDayRange) {
        params.set("overlap", "1");
        params.set("estimateNoCharge", "1");
      }
      return fetchAnalytics<{
        trips: PeriodTripRow[];
        sessions: ChargingSessionRow[];
        estimatedNoChargeDayPricePerKwh?: number | null;
      }>(`/api/vehicle/analytics?${params.toString()}`);
    },
    retry: false,
  });

  const baselineQuery = useQuery({
    queryKey: ["vehicle-analytics", "baseline", vehicleId],
    queryFn: () =>
      fetchAnalytics<{ medianKwh100: number | null; sampleTripCount: number }>(
        `/api/vehicle/analytics?type=baseline&vehicle_id=${encodeURIComponent(vehicleId)}&days=30`,
      ),
    enabled: isDayRange,
  });

  const periodTrips = periodOverviewQuery.data?.trips ?? EMPTY_PERIOD_TRIPS;
  const periodSessions =
    periodOverviewQuery.data?.sessions ?? EMPTY_PERIOD_SESSIONS;

  const periodSummary = useMemo(
    () =>
      computeHistoryPeriodSummary(
        periodSessions,
        periodTrips,
        telemetryWindow.from,
        telemetryWindow.to,
      ),
    [periodSessions, periodTrips, telemetryWindow.from, telemetryWindow.to],
  );

  const periodSummaryLoading = periodOverviewQuery.isLoading;

  const periodCostPerKm = useMemo(() => {
    if (!periodSummary.hasPricedSessions || periodSummary.distanceKm <= 0)
      return null;
    return periodSummary.chargingCost / periodSummary.distanceKm;
  }, [periodSummary]);

  const sohQuery = useVoltflowMateSohHistoryQuery({
    range: historyRange,
    anchorDate,
    vehicleId,
  });
  const sohPanelState = resolveSohPanelState({
    isLoading: sohQuery.isLoading,
    hasError: sohQuery.isError,
    pointCount: sohQuery.data?.length ?? 0,
  });

  const criticalQueriesSettled =
    !historyQuery.isFetching &&
    !periodOverviewQuery.isFetching &&
    !sohQuery.isFetching;
  const [phantomSectionRef, phantomEnabled] = useDeferredAnalyticsSection(
    criticalQueriesSettled,
  );
  const [routeInsightsSectionRef, routeInsightsEnabled] =
    useDeferredAnalyticsSection(criticalQueriesSettled);
  const [lifetimeMapSectionRef, lifetimeMapEnabled] =
    useDeferredAnalyticsSection(criticalQueriesSettled);
  const [rangePredictionSectionRef, rangePredictionEnabled] =
    useDeferredAnalyticsSection(criticalQueriesSettled);

  const phantomQuery = useQuery({
    queryKey: [
      "vehicle-analytics",
      "phantom",
      vehicleId,
      historyRange,
      anchorDate,
    ],
    queryFn: () =>
      fetchAnalytics<{
        rows: { date: string; drainPercent: number; idleHours: number }[];
      }>(
        `/api/vehicle/analytics?type=phantom&vehicle_id=${encodeURIComponent(vehicleId)}&from=${encodeURIComponent(telemetryWindow.from)}&to=${encodeURIComponent(telemetryWindow.to)}`,
      ),
    enabled: phantomEnabled,
    retry: false,
  });

  const rangePredictionQuery = useQuery({
    queryKey: [
      "vehicle-analytics",
      "range-prediction",
      vehicleId,
      historyRange,
      anchorDate,
    ],
    queryFn: () =>
      fetchAnalytics<RangePredictionReport>(
        `/api/vehicle/analytics?type=range-prediction&vehicle_id=${encodeURIComponent(vehicleId)}&from=${encodeURIComponent(telemetryWindow.from)}&to=${encodeURIComponent(telemetryWindow.to)}`,
      ),
    enabled: rangePredictionEnabled,
    retry: false,
  });

  const routeInsightsQuery = useQuery({
    queryKey: [
      "vehicle-analytics",
      "route-insights",
      vehicleId,
      currentOutsideTemp,
    ],
    queryFn: () => {
      const params = new URLSearchParams({
        type: "route-insights",
        vehicle_id: vehicleId,
      });
      if (currentOutsideTemp != null) {
        params.set("outside_temp", String(currentOutsideTemp));
      }
      return fetchAnalytics<RouteInsightsResult>(
        `/api/vehicle/analytics?${params.toString()}`,
      );
    },
    enabled: routeInsightsEnabled,
    retry: false,
  });

  const mapQuery = useQuery({
    queryKey: ["vehicle-analytics", "lifetime-map", vehicleId],
    queryFn: () =>
      fetchAnalytics<{ points: VoltflowMateTripTrackPointRow[] }>(
        `/api/vehicle/lifetime-map?vehicle_id=${encodeURIComponent(vehicleId)}`,
      ),
    enabled: lifetimeMapEnabled,
  });

  const periodOverviewState = resolveAnalyticsPanelState({
    isLoading: periodOverviewQuery.isLoading,
    hasError: periodOverviewQuery.status === "error",
    itemCount: periodTrips.length + periodSessions.length,
  });
  const phantomNightQuery = useQuery({
    queryKey: ["vehicle-analytics", "phantom-night", vehicleId],
    queryFn: () =>
      fetchAnalytics<{ night: PhantomDrainNight | null }>(
        `/api/vehicle/analytics?type=phantom-night&vehicle_id=${encodeURIComponent(vehicleId)}`,
      ),
    enabled: phantomEnabled,
  });
  const phantomPanelState = resolveAnalyticsPanelState({
    isLoading: !phantomEnabled || phantomQuery.isLoading,
    hasError: phantomQuery.status === "error",
    itemCount: phantomQuery.data?.rows.length ?? 0,
  });
  const rangePredictionPanelState = resolveAnalyticsPanelState({
    isLoading: !rangePredictionEnabled || rangePredictionQuery.isLoading,
    hasError: rangePredictionQuery.status === "error",
    itemCount:
      (rangePredictionQuery.data?.gradedCount ?? 0) +
      (rangePredictionQuery.data?.trust ? 1 : 0),
  });
  const routeInsightsPanelState = resolveAnalyticsPanelState({
    isLoading: !routeInsightsEnabled || routeInsightsQuery.isLoading,
    hasError: routeInsightsQuery.status === "error",
    itemCount:
      (routeInsightsQuery.data?.routes.length ?? 0) +
      (routeInsightsQuery.data?.parkedRoutes.length ?? 0),
  });

  const historyPoints = historyQuery.data ?? EMPTY_HISTORY_POINTS;

  const summary = useMemo(
    () =>
      buildAnalyticsSummary({
        points: historyPoints,
        trips: periodTrips,
      }),
    [historyPoints, periodTrips],
  );

  const barCharts = useAnalyticsBarCharts(
    historyPoints,
    periodTrips,
    historyRange,
    locale as Locale,
    tx,
  );

  // Currency symbol for charging cost bar chart
  const currencyUnit =
    formatCurrencyAmount(currency, 0, locale as Locale)
      .replace(/[\d.,\s]/g, "")
      .trim() || currency;

  const chargingBarCharts = useChargingBarCharts(
    periodSessions,
    historyRange,
    locale as Locale,
    currencyUnit,
    tx,
  );

  const handleRangeChange = (range: TelemetryHistoryRange) => {
    const nextDate = analyticsRangeAnchorForCurrentDate(range);
    setHistoryRange(range);
    setAnchorDate(nextDate);
    notifyState(range, nextDate);
  };

  const handleAnchorDateChange = (date: string) => {
    setAnchorDate(date);
    notifyState(historyRange, date);
  };

  const tempConsumptionBuckets = useMemo(
    () => consumptionByOutsideTemp(periodTrips),
    [periodTrips],
  );

  // Scoped to the selected range like every other analytics card: it reads the same
  // period-filtered session list, so day/week/month/quarter/year all narrow it too.
  const chargeDeltaTrend = useMemo(
    () => buildChargeDeltaTrend(periodSessions, sohQuery.data ?? []),
    [periodSessions, sohQuery.data],
  );

  // Same period-filtered sessions as chargeDeltaTrend, but reads the noise-robust
  // end_median_cell_delta_v (median over the top-of-charge window) instead of the raw
  // per-session max, and adds a provisional status/trend classification on top.
  const batteryConsistency = useMemo(
    () => buildBatteryConsistencySummary(periodSessions, sohQuery.data ?? []),
    [periodSessions, sohQuery.data],
  );

  const auxDailyPoints = auxVoltageQuery.data ?? EMPTY_AUX_DAILY_POINTS;
  const visibleAuxDailyPoints = useMemo(() => {
    const auxWindow = resolveAuxTrendWindow(historyRange, telemetryWindow);
    return auxDailyPoints.filter((point) => {
      const time = Date.parse(`${point.date}T00:00:00Z`);
      return (
        time >= Date.parse(auxWindow.from) && time <= Date.parse(auxWindow.to)
      );
    });
  }, [auxDailyPoints, historyRange, telemetryWindow]);
  const auxBaseline = useMemo(
    () => computeAuxVoltageBaseline(auxDailyPoints),
    [auxDailyPoints],
  );
  const lowAuxDayCount = visibleAuxDailyPoints.filter(
    (point) =>
      point.vResting != null &&
      point.vResting < auxLowVoltage(auxBatteryChemistry),
  ).length;
  const auxWindowExtremes = useMemo(() => {
    if (isDayRange) {
      const samples = historyPoints.flatMap((point) => {
        const voltage = normalizeAuxVoltage(point.telemetry.aux_voltage_v);
        return voltage == null
          ? []
          : [{ voltage, time: Date.parse(point.device_time) }];
      });
      if (samples.length === 0) return null;
      return {
        min: samples.reduce((best, sample) =>
          sample.voltage < best.voltage ? sample : best,
        ),
        max: samples.reduce((best, sample) =>
          sample.voltage > best.voltage ? sample : best,
        ),
      };
    }
    if (visibleAuxDailyPoints.length === 0) return null;
    const minPoint = visibleAuxDailyPoints.reduce((best, point) =>
      point.vMin < best.vMin ? point : best,
    );
    const maxPoint = visibleAuxDailyPoints.reduce((best, point) =>
      point.vMax > best.vMax ? point : best,
    );
    return {
      min: {
        voltage: minPoint.vMin,
        time: Date.parse(`${minPoint.date}T12:00:00Z`),
      },
      max: {
        voltage: maxPoint.vMax,
        time: Date.parse(`${maxPoint.date}T12:00:00Z`),
      },
    };
  }, [historyPoints, isDayRange, visibleAuxDailyPoints]);
  const formatAuxExtreme = (sample: { voltage: number; time: number }) => {
    const when = new Date(sample.time).toLocaleString(
      locale,
      isDayRange
        ? { hour: "2-digit", minute: "2-digit" }
        : { year: "numeric", month: "short", day: "numeric" },
    );
    return { value: `${sample.voltage.toFixed(2)} V`, hint: when };
  };

  const latestSohReading = useMemo(() => {
    const points = (sohQuery.data ?? []).filter(
      (point) => typeof point.telemetry.soh_percent === "number",
    );
    if (points.length === 0) return null;

    return points.reduce((best, point) =>
      Date.parse(point.device_time) >= Date.parse(best.device_time)
        ? point
        : best,
    );
  }, [sohQuery.data]);
  const latestSohPercent = latestSohReading?.telemetry.soh_percent ?? null;

  const exportBase = `/api/vehicle/export?format=csv&vehicle_id=${encodeURIComponent(vehicleId)}&from=${telemetryWindow.from}&to=${telemetryWindow.to}`;
  // The dev prefix is browser-only, and must not differ during hydration.
  const devRoute = useSyncExternalStore(subscribeToBrowserCapability, isDevAppRoute, () => false);
  const exportUrl = devRoute ? withDevApiParams(exportBase) : exportBase;

  const historySubtitle =
    historyRange === "day"
      ? t("vehicle.analytics.daySubtitle")
      : t("vehicle.analytics.historySubtitle");

  const baseline = baselineQuery.data
    ? {
        medianKwh100: baselineQuery.data.medianKwh100,
        sampleTripCount: baselineQuery.data.sampleTripCount,
      }
    : null;

  const { data: profile } = useProfileQuery();
  const updateProfile = useUpdateProfile();
  const [localCardOrder, setLocalCardOrder] = useState<AnalyticsCardId[]>(
    () => loadStoredCardOrder() ?? [...DEFAULT_ANALYTICS_CARD_ORDER],
  );
  const [reorderMode, setReorderMode] = useState(false);

  // The profile is the cross-device copy and wins when it has a value; the browser's
  // instant localStorage copy covers renders before the profile loads and signed-out use.
  // Reordering writes both, so they converge.
  const profileCardOrder = profile?.analytics_card_order;
  const cardOrder = useMemo(() => {
    if (profileCardOrder?.length) {
      return normalizeCardOrder(profileCardOrder);
    }
    return localCardOrder;
  }, [profileCardOrder, localCardOrder]);

  const reorderSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { delay: 250, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const handleCardDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = cardOrder.indexOf(active.id as AnalyticsCardId);
    const to = cardOrder.indexOf(over.id as AnalyticsCardId);
    if (from < 0 || to < 0) return;
    const next = arrayMove(cardOrder, from, to);
    setLocalCardOrder(next);
    storeCardOrderLocally(next);
    void updateProfile({ analytics_card_order: next });
  };

  // Each Analytics card as a keyed node; rendered in the user's saved order.
  const cardSections: Record<AnalyticsCardId, ReactNode> = {
    soh: (
      <section className="voltflow-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-heading text-2xl font-semibold tracking-tight">
              {t("vehicle.analytics.sohTitle")}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {sohPanelState === "single" && latestSohReading
                ? t("vehicle.analytics.sohLatestReading", {
                    date: new Date(latestSohReading.device_time).toLocaleString(
                      locale,
                      {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                      },
                    ),
                  })
                : t("vehicle.analytics.sohSubtitle")}
            </p>
          </div>
          {latestSohPercent != null ? (
            <p className="font-heading text-4xl font-bold tabular-nums tracking-tight text-[var(--voltflow-cyan)]">
              {fmt(latestSohPercent, 1)}
              <span className="ml-0.5 text-xl font-semibold text-muted-foreground">
                %
              </span>
            </p>
          ) : null}
        </div>
        <div className="mt-4">
          {sohPanelState === "loading" ? (
            <Skeleton className="h-40 rounded-2xl" />
          ) : sohPanelState === "error" ? (
            <div className="rounded-2xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
              <p className="text-destructive">
                {t("vehicle.analytics.sohLoadError")}
              </p>
              <button
                type="button"
                className="mt-3 rounded-full border border-border px-3 py-1.5 font-semibold text-foreground transition hover:border-primary/40 disabled:opacity-50"
                disabled={sohQuery.isFetching}
                onClick={() => void sohQuery.refetch()}
              >
                {t("vehicle.analytics.sohRetry")}
              </button>
            </div>
          ) : sohPanelState === "empty" ? (
            <p className="rounded-2xl border border-border bg-white/[0.03] p-4 text-sm text-muted-foreground">
              {t("vehicle.analytics.sohNoData")}
            </p>
          ) : sohPanelState === "single" ? (
            <p className="rounded-2xl border border-border bg-white/[0.03] p-4 text-sm text-muted-foreground">
              {t("vehicle.analytics.sohSinglePoint")}
            </p>
          ) : retentionQuery.data?.isPremium ? (
            <SohTrendChart points={sohQuery.data ?? []} locale={locale} />
          ) : (
            <PremiumFeatureGate
              title={t("settings.premiumGates.diagnosticsTitle")}
            >
              <p className="text-sm text-muted-foreground">
                {t("settings.premiumGates.diagnosticsBody")}
              </p>
            </PremiumFeatureGate>
          )}
        </div>
      </section>
    ),

    battery_health: (
      <section className="voltflow-card p-5">
        <div>
          <h2 className="font-heading text-2xl font-semibold tracking-tight">
            {t("vehicle.analytics.batteryHealthTitle")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("vehicle.analytics.batteryHealthSubtitle")}
          </p>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-border bg-white/[0.03] p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
              {t("vehicle.analytics.batteryHealthSohLabel")}
            </p>
            {latestSohPercent != null ? (
              <p className="mt-1 font-heading text-3xl font-bold tabular-nums tracking-tight text-[var(--voltflow-cyan)]">
                {fmt(latestSohPercent, 1)}
                <span className="ml-0.5 text-lg font-semibold text-muted-foreground">
                  %
                </span>
              </p>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">
                {t("vehicle.analytics.batteryHealthStatusInsufficientData")}
              </p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">
              {t("vehicle.analytics.batteryHealthSohEstimateNote")}
            </p>
          </div>

          <div className="rounded-2xl border border-border bg-white/[0.03] p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
              {t("vehicle.analytics.batteryHealthConsistencyLabel")}
            </p>
            {batteryConsistency.latest ? (
              <>
                <p className="mt-1 font-heading text-3xl font-bold tabular-nums tracking-tight text-[var(--voltflow-cyan)]">
                  {fmt(batteryConsistency.latest.cellDeltaMv, 0)}
                  <span className="ml-0.5 text-lg font-semibold text-muted-foreground">
                    mV
                  </span>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("vehicle.analytics.batteryHealthConsistencyAtSoc", {
                    value: fmt(batteryConsistency.latest.deltaSoc, 0),
                  })}
                </p>
                <div className="mt-2 flex flex-wrap gap-2 text-xs">
                  <span className="rounded-full border border-border px-2.5 py-1 font-semibold text-foreground">
                    {t(BATTERY_HEALTH_STATUS_KEY[batteryConsistency.status])}
                  </span>
                  <span className="rounded-full border border-border px-2.5 py-1 text-muted-foreground">
                    {t(BATTERY_HEALTH_TREND_KEY[batteryConsistency.trend])}
                  </span>
                </div>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">
                {t("vehicle.analytics.batteryHealthNoData")}
              </p>
            )}
          </div>
        </div>

        <ul className="mt-4 space-y-1.5 border-t border-border/70 pt-3 text-xs text-muted-foreground">
          <li>{t("vehicle.analytics.batteryHealthCannotIdentifyCell")}</li>
          <li>{t("vehicle.analytics.batteryHealthTemperatureNote")}</li>
        </ul>
      </section>
    ),

    cell_balance: (
      <section className="voltflow-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-heading text-2xl font-semibold tracking-tight">
              {t("vehicle.analytics.cellDeltaTitle")}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("vehicle.analytics.cellDeltaSubtitle")}
            </p>
          </div>
          {chargeDeltaTrend.fullCharges.length > 0 ? (
            <div className="text-right">
              <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                {t("vehicle.analytics.cellDeltaLatest")}
              </p>
              <p className="font-heading text-4xl font-bold tabular-nums tracking-tight text-[var(--voltflow-cyan)]">
                {(
                  chargeDeltaTrend.fullCharges[
                    chargeDeltaTrend.fullCharges.length - 1
                  ].deltaV * 1000
                ).toFixed(0)}
                <span className="ml-0.5 text-xl font-semibold text-muted-foreground">
                  mV
                </span>
              </p>
            </div>
          ) : null}
        </div>
        <div className="mt-4">
          {periodOverviewState === "loading" ? (
            <Skeleton className="h-40 rounded-2xl" />
          ) : periodOverviewState === "error" ? (
            <AnalyticsLoadError
              message={tx("vehicle.analytics.periodOverviewLoadError")}
              retrying={periodOverviewQuery.isFetching}
              onRetry={() => void periodOverviewQuery.refetch()}
            />
          ) : chargeDeltaTrend.fullCharges.length === 0 ? (
            <p className="rounded-2xl border border-border bg-white/[0.03] p-4 text-sm text-muted-foreground">
              {t("vehicle.analytics.cellDeltaNoData")}
            </p>
          ) : retentionQuery.data?.isPremium ? (
            <ChargeDeltaTrendChart
              trend={chargeDeltaTrend}
              locale={locale}
              tx={tx}
            />
          ) : (
            <PremiumFeatureGate
              title={t("settings.premiumGates.diagnosticsTitle")}
            >
              <p className="text-sm text-muted-foreground">
                {t("settings.premiumGates.diagnosticsBody")}
              </p>
            </PremiumFeatureGate>
          )}
        </div>
      </section>
    ),

    aux_12v: (
      <section className="voltflow-card p-5">
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          {tx("vehicle.analytics.aux12vTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {tx("vehicle.analytics.aux12vSubtitle")}
        </p>
        {auxVoltageQuery.isLoading && !isDayRange ? (
          <Skeleton className="mt-4 h-52 rounded-2xl" />
        ) : auxVoltageQuery.error && !isDayRange ? (
          <p className="mt-4 rounded-2xl border border-border bg-white/[0.03] p-4 text-sm text-muted-foreground">
            {tx("vehicle.analytics.aux12vNoData")}
          </p>
        ) : (
            isDayRange
              ? historyPoints.some(
                  (point) => typeof point.telemetry.aux_voltage_v === "number",
                )
              : visibleAuxDailyPoints.length > 0
          ) ? (
          <>
            <div className="mt-4">
              <AuxVoltageTrendChart
                range={historyRange}
                dailyPoints={visibleAuxDailyPoints}
                dayPoints={historyPoints}
                baseline={auxBaseline.baseline}
                chemistry={auxBatteryChemistry}
                locale={locale}
                tx={tx}
              />
            </div>
            {auxWindowExtremes ? (
              <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
                <AnalyticsStat
                  label={t("auxVoltageStats.minimum") as string}
                  {...formatAuxExtreme(auxWindowExtremes.min)}
                />
                <AnalyticsStat
                  label={t("auxVoltageStats.maximum") as string}
                  {...formatAuxExtreme(auxWindowExtremes.max)}
                />
                {!isDayRange && auxBaseline.restingNow != null ? (
                  <AnalyticsStat
                    label={tx("vehicle.analytics.aux12vRestingNow")}
                    value={`${fmt(auxBaseline.restingNow, 2)} V`}
                  />
                ) : null}
                {!isDayRange && auxBaseline.sufficient ? (
                  <AnalyticsStat
                    label={tx("vehicle.analytics.aux12vBaseline")}
                    value={`${fmt(auxBaseline.baseline, 2)} V`}
                  />
                ) : null}
                {!isDayRange && auxBaseline.sufficient ? (
                  <AnalyticsStat
                    label={tx("vehicle.analytics.aux12vChange")}
                    value={`${(auxBaseline.change ?? 0) >= 0 ? "+" : ""}${fmt(auxBaseline.change, 2)} V`}
                  />
                ) : null}
              </div>
            ) : null}
            {!isDayRange && !auxBaseline.sufficient ? (
              <p className="mt-3 rounded-2xl border border-border bg-white/[0.03] p-4 text-sm text-muted-foreground">
                {tx("vehicle.analytics.aux12vNotEnough", {
                  count: auxBaseline.restingDayCount,
                  required: AUX_MIN_RESTING_DAYS,
                })}
              </p>
            ) : null}
            {!isDayRange && auxBaseline.sufficient ? (
              <p className="mt-3 text-xs text-muted-foreground">
                {tx("vehicle.analytics.aux12vBasedOn", {
                  count: auxBaseline.restingDayCount,
                })}
              </p>
            ) : null}
            {lowAuxDayCount > 0 ? (
              <p className="mt-2 text-sm text-amber-400">
                {tx("vehicle.analytics.aux12vLowDays", {
                  count: lowAuxDayCount,
                })}
              </p>
            ) : null}
            {!retentionQuery.data?.isPremium &&
            (historyRange === "quarter" || historyRange === "year") ? (
              <p className="mt-2 text-xs text-muted-foreground">
                {tx("vehicle.analytics.aux12vPremiumHistory")}
              </p>
            ) : null}
          </>
        ) : (
          <p className="mt-4 rounded-2xl border border-border bg-white/[0.03] p-4 text-sm text-muted-foreground">
            {tx("vehicle.analytics.aux12vNoData")}
          </p>
        )}
      </section>
    ),

    charging_trends:
      !isDayRange && chargingBarCharts.length > 0 ? (
        <section className="voltflow-card p-5">
          <h2 className="font-heading text-2xl font-semibold tracking-tight">
            {t("vehicle.analytics.chargingTrendsTitle")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("vehicle.analytics.chargingTrendsSubtitle")}
          </p>
          {periodOverviewQuery.isLoading ? (
            <div className="mt-5 grid gap-3 md:grid-cols-2">
              <Skeleton className="h-52 rounded-2xl" />
              <Skeleton className="h-52 rounded-2xl" />
            </div>
          ) : (
            <div className="mt-5 grid gap-3 md:grid-cols-2">
              {chargingBarCharts.map((chart) => (
                <TelemetryBarChart key={chart.title} chart={chart} />
              ))}
            </div>
          )}
          {historyRange === "week" && periodSessions.length > 0 ? (
            <ChargingSessionsComparison sessions={periodSessions} vehicleId={vehicleId} />
          ) : null}
        </section>
      ) : null,

    phantom: (
      <section ref={phantomSectionRef} className="voltflow-card p-5">
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          {t("vehicle.analytics.phantomTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("vehicle.analytics.phantomSubtitle")}
        </p>
        <div className="mt-4">
          <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
            {t("vehicle.analytics.phantomNightTitle")}
          </p>
          {phantomNightQuery.isLoading ? (
            <Skeleton className="mt-2 h-20 rounded-2xl" />
          ) : phantomNightQuery.data?.night ? (
            <dl className="mt-2 divide-y divide-border rounded-2xl border border-border bg-white/[0.02] text-sm">
              {[
                [
                  t("vehicle.analytics.phantomNightWindow") as string,
                  `${formatNightTime(phantomNightQuery.data.night.startedAt)} – ${formatNightTime(phantomNightQuery.data.night.endedAt)}`,
                ],
                [
                  t("vehicle.analytics.phantomNightSoc") as string,
                  `${phantomNightQuery.data.night.socStart}% → ${phantomNightQuery.data.night.socEnd}%`,
                ],
                [
                  t("vehicle.analytics.phantomDrain") as string,
                  `${phantomNightQuery.data.night.drainPercent.toFixed(1)}%`,
                ],
                [
                  t("vehicle.analytics.phantomNightIdle") as string,
                  `${phantomNightQuery.data.night.idleHours.toFixed(1)} h`,
                ],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="flex items-baseline justify-between gap-4 px-3 py-2"
                >
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-right font-semibold tabular-nums">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              {t("vehicle.analytics.phantomNightEmpty")}
            </p>
          )}
        </div>
        {phantomPanelState === "loading" ? (
          <Skeleton className="mt-4 h-52 rounded-2xl" />
        ) : phantomPanelState === "error" ? (
          <div className="mt-4">
            <AnalyticsLoadError
              message={tx("vehicle.analytics.phantomLoadError")}
              retrying={phantomQuery.isFetching}
              onRetry={() => void phantomQuery.refetch()}
            />
          </div>
        ) : phantomPanelState === "empty" ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {t("vehicle.analytics.phantomEmpty")}
          </p>
        ) : (
          <div className="mt-4">
            <PhantomDrainBarChart rows={phantomQuery.data?.rows ?? []} />
          </div>
        )}
      </section>
    ),

    range_prediction: (
      <section ref={rangePredictionSectionRef} className="voltflow-card p-5">
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          {t("vehicle.analytics.rangePredictionTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("vehicle.analytics.rangePredictionSubtitle")}
        </p>
        {rangePredictionPanelState === "loading" ? (
          <Skeleton className="mt-4 h-52 rounded-2xl" />
        ) : rangePredictionPanelState === "error" ? (
          <div className="mt-4">
            <AnalyticsLoadError
              message={tx("vehicle.analytics.rangePredictionLoadError")}
              retrying={rangePredictionQuery.isFetching}
              onRetry={() => void rangePredictionQuery.refetch()}
            />
          </div>
        ) : rangePredictionPanelState === "empty" ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {t("vehicle.analytics.rangePredictionEmpty")}
          </p>
        ) : (
          <RangePredictionReportView
            report={rangePredictionQuery.data as RangePredictionReport}
            locale={locale}
            tx={tx}
          />
        )}
      </section>
    ),

    consumption_vs_temp:
      tempConsumptionBuckets.length >= 2 ? (
        <section className="voltflow-card p-5">
          <h2 className="font-heading text-2xl font-semibold tracking-tight">
            {t("vehicle.analytics.consumptionVsTemp")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("vehicle.analytics.consumptionVsTempSubtitle")}
          </p>
          <div className="mt-4">
            <TempConsumptionBarChart buckets={tempConsumptionBuckets} />
          </div>
        </section>
      ) : null,

    route_insights: (
      <section ref={routeInsightsSectionRef} className="voltflow-card p-5">
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          {t("vehicle.analytics.routeInsightsTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("vehicle.analytics.routeInsightsSubtitle")}
        </p>
        <RouteInsightsSection
          routes={routeInsightsQuery.data?.routes ?? []}
          parkedRoutes={routeInsightsQuery.data?.parkedRoutes ?? []}
          isLoading={routeInsightsPanelState === "loading"}
          hasError={routeInsightsPanelState === "error"}
          onRetry={() => void routeInsightsQuery.refetch()}
          isRetrying={routeInsightsQuery.isFetching}
          vehicleId={vehicleId}
        />
      </section>
    ),

    lifetime_map: (
      <section ref={lifetimeMapSectionRef} className="voltflow-card p-5">
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          {t("vehicle.analytics.lifetimeMapTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("vehicle.analytics.lifetimeMapSubtitle")}
        </p>
        <div className="mt-4">
          <RouteMap
            trackPoints={mapQuery.data?.points ?? []}
            isLoading={!lifetimeMapEnabled || mapQuery.isLoading}
            hasError={Boolean(mapQuery.error)}
            embedded
          />
        </div>
      </section>
    ),

    export: (
      <section className="voltflow-card p-5">
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          {t("vehicle.analytics.exportTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("vehicle.analytics.exportSubtitle")}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button asChild variant="outline">
            <a href={exportUrl} download>
              {t("vehicle.analytics.exportCsv")}
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href={exportUrl.replace("format=csv", "format=json")} download>
              {t("vehicle.analytics.exportJson")}
            </a>
          </Button>
        </div>
      </section>
    ),
  };

  const visibleCardIds = cardOrder.filter((id) => cardSections[id] != null);

  return (
    <div className="grid gap-3">
      <section className="voltflow-card p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-heading text-2xl font-semibold tracking-tight">
              {t("vehicle.analytics.historyTitle")}
            </h2>
            {!isDayRange ? (
              <p className="mt-1 text-sm text-muted-foreground">
                {historySubtitle}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {HISTORY_RANGES.map((range) => (
              <button
                key={range}
                type="button"
                onClick={() => handleRangeChange(range)}
                className={
                  "rounded-full border px-3 py-1.5 text-sm capitalize transition " +
                  (historyRange === range
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:border-primary/40")
                }
              >
                {t(`vehicle.analytics.range.${range}`)}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setReorderMode((value) => !value)}
              aria-pressed={reorderMode}
              aria-label={
                reorderMode
                  ? tx("vehicle.analytics.reorderDone")
                  : tx("vehicle.analytics.reorderMode")
              }
              title={
                reorderMode
                  ? tx("vehicle.analytics.reorderDone")
                  : tx("vehicle.analytics.reorderMode")
              }
              className={
                "inline-flex size-9 items-center justify-center rounded-full border transition " +
                (reorderMode
                  ? "border-primary bg-primary text-[#06110B]"
                  : "border-primary/50 bg-primary/15 text-primary hover:bg-primary/25")
              }
            >
              {reorderMode ? (
                <Check className="size-5" aria-hidden />
              ) : (
                <GripVertical className="size-5" aria-hidden />
              )}
            </button>
          </div>
        </div>
        {reorderMode ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {tx("vehicle.analytics.reorderHint")}
          </p>
        ) : null}
        <AnalyticsRangeAnchorPicker
          range={historyRange}
          anchorDate={anchorDate}
          onAnchorDateChange={handleAnchorDateChange}
          tx={tx}
        />

        <div className="mt-4">
          {periodOverviewState === "error" ? (
            <AnalyticsLoadError
              message={tx("vehicle.analytics.periodOverviewLoadError")}
              retrying={periodOverviewQuery.isFetching}
              onRetry={() => void periodOverviewQuery.refetch()}
            />
          ) : periodOverviewState === "empty" ? (
            <p className="rounded-2xl border border-border bg-white/[0.03] p-4 text-sm text-muted-foreground">
              {t("vehicle.analytics.periodOverviewEmpty")}
            </p>
          ) : (
            <HistoryDaySummaryCard
              summary={periodSummary}
              loading={periodSummaryLoading}
              locale={locale as Locale}
              currency={currency}
              scope={historyRange}
              requireCharging={false}
              estimatedNoChargePricePerKwh={
                periodOverviewQuery.data?.estimatedNoChargeDayPricePerKwh ??
                null
              }
            />
          )}
        </div>

        {isDayRange ? (
          <AnalyticsDayView
            summary={summary}
            trips={periodTrips}
            baseline={baseline}
            historyPoints={historyPoints}
            anchorDate={anchorDate}
            isLoading={historyQuery.isLoading || periodOverviewQuery.isLoading}
            hasSummaryError={Boolean(
              historyQuery.error || periodOverviewQuery.error,
            )}
            hasTripsError={Boolean(periodOverviewQuery.error)}
            historyLoading={historyQuery.isLoading}
            historyError={Boolean(historyQuery.error)}
          />
        ) : (
          <>
            {historyQuery.isLoading || periodOverviewState === "loading" ? (
              <AnalyticsSummaryStatsLoading />
            ) : periodOverviewState === "error" ? (
              <AnalyticsLoadError
                message={tx("vehicle.analytics.periodOverviewLoadError")}
                retrying={periodOverviewQuery.isFetching}
                onRetry={() => void periodOverviewQuery.refetch()}
              />
            ) : (
              <AnalyticsSummaryStats
                summary={summary}
                chargedKwh={
                  periodSummary.chargedKwh > 0 ? periodSummary.chargedKwh : null
                }
              />
            )}
            {!periodSummaryLoading && periodSummary.hasPricedSessions ? (
              <div className="mt-3 grid grid-cols-2 gap-3 min-[430px]:grid-cols-3">
                <AnalyticsStat
                  label={t("vehicle.analytics.cost") as string}
                  value={formatMoney(periodSummary.chargingCost)}
                />
                {periodCostPerKm != null ? (
                  <AnalyticsStat
                    label={t("vehicle.analytics.costPerKm") as string}
                    value={`${formatMoney(periodCostPerKm, 3)}/km`}
                  />
                ) : null}
              </div>
            ) : null}

            <div className="mt-4">
              <TelemetryHistoryCharts
                points={historyPoints}
                isLoading={historyQuery.isLoading}
                hasError={Boolean(historyQuery.error)}
                embedded
                chartMode="analytics"
                historyRange={historyRange}
                anchorDate={anchorDate}
                barCharts={barCharts}
              />
            </div>
          </>
        )}
      </section>

      {reorderMode ? (
        <DndContext
          sensors={reorderSensors}
          collisionDetection={closestCenter}
          onDragEnd={handleCardDragEnd}
        >
          <SortableContext
            items={visibleCardIds}
            strategy={verticalListSortingStrategy}
          >
            {visibleCardIds.map((id) => (
              <AnalyticsSortableCard key={id} id={id} label={id}>
                {cardSections[id]}
              </AnalyticsSortableCard>
            ))}
          </SortableContext>
        </DndContext>
      ) : (
        visibleCardIds.map((id) => (
          <Fragment key={id}>{cardSections[id]}</Fragment>
        ))
      )}
    </div>
  );
}

function SohTrendChart({
  points,
  locale,
}: {
  points: TelemetryHistoryPoint[];
  locale: string;
}) {
  const validPoints = points
    .filter(
      (p) =>
        typeof p.telemetry.soh_percent === "number" &&
        Number.isFinite(p.telemetry.soh_percent),
    )
    .map((p) => ({
      time: Date.parse(p.device_time),
      soh: p.telemetry.soh_percent as number,
    }))
    .sort((a, b) => a.time - b.time);

  if (validPoints.length < 2) return null;

  const minTime = validPoints[0].time;
  const maxTime = validPoints[validPoints.length - 1].time;
  const minSoh = Math.min(...validPoints.map((p) => p.soh));
  const maxSoh = Math.max(...validPoints.map((p) => p.soh));
  const sohPad = Math.max((maxSoh - minSoh) * 0.2, 0.5);
  const yMin = Math.max(0, minSoh - sohPad);
  const yMax = Math.min(105, maxSoh + sohPad);

  const xFn = (time: number) => {
    if (maxTime === minTime) return 176;
    return 34 + ((time - minTime) / (maxTime - minTime)) * 284;
  };
  const yFn = (soh: number) => {
    if (yMax === yMin) return 60;
    return 104 - ((soh - yMin) / (yMax - yMin)) * 88;
  };

  const pathD = validPoints
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"} ${xFn(p.time).toFixed(1)} ${yFn(p.soh).toFixed(1)}`,
    )
    .join(" ");

  const latest = validPoints[validPoints.length - 1];
  const dateFmt = (ms: number) =>
    new Date(ms).toLocaleDateString(locale, { month: "short", day: "numeric" });
  const midTime = (minTime + maxTime) / 2;

  const yTicks = [
    { v: yMax, label: `${yMax.toFixed(1)}%` },
    { v: (yMin + yMax) / 2, label: `${((yMin + yMax) / 2).toFixed(1)}%` },
    { v: yMin, label: `${yMin.toFixed(1)}%` },
  ];

  return (
    <svg className="h-44 w-full overflow-visible" viewBox="0 0 340 140">
      <line
        x1="34"
        x2="318"
        y1="104"
        y2="104"
        stroke="currentColor"
        className="text-border"
        strokeWidth="1"
      />
      <line
        x1="34"
        x2="34"
        y1="16"
        y2="104"
        stroke="currentColor"
        className="text-border"
        strokeWidth="1"
      />
      {yTicks.map((tick) => (
        <g key={tick.label}>
          <line
            x1="34"
            x2="318"
            y1={yFn(tick.v)}
            y2={yFn(tick.v)}
            stroke="currentColor"
            className="text-border/40"
            strokeWidth="1"
            strokeDasharray="4 6"
          />
          <text
            x="29"
            y={yFn(tick.v) + 3}
            textAnchor="end"
            fontSize="9"
            className="fill-muted-foreground"
          >
            {tick.label}
          </text>
        </g>
      ))}
      {[minTime, midTime, maxTime].map((t, i) => (
        <g key={i}>
          <line
            x1={xFn(t)}
            x2={xFn(t)}
            y1="104"
            y2="109"
            stroke="currentColor"
            className="text-border"
            strokeWidth="1"
          />
          <text
            x={xFn(t)}
            y="122"
            textAnchor="middle"
            fontSize="9"
            className="fill-muted-foreground"
          >
            {dateFmt(t)}
          </text>
        </g>
      ))}
      <path
        d={pathD}
        fill="none"
        stroke="var(--voltflow-cyan)"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {validPoints.length <= 60
        ? validPoints.map((p, i) => (
            <circle
              key={i}
              cx={xFn(p.time)}
              cy={yFn(p.soh)}
              r="2.5"
              fill="var(--voltflow-cyan)"
            />
          ))
        : null}
      <circle
        cx={xFn(latest.time)}
        cy={yFn(latest.soh)}
        r="5"
        fill="var(--voltflow-cyan)"
        stroke="#fff"
        strokeWidth="1.5"
      />
    </svg>
  );
}

function formatNightTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function AnalyticsStat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-2xl border border-border bg-white/[0.02] p-3">
      <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 font-heading text-lg font-semibold tabular-nums">
        {value}
      </p>
      {hint ? (
        <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function RangePredictionReportView({
  report,
  locale,
  tx,
}: {
  report: RangePredictionReport;
  locale: Locale;
  tx: Translator;
}) {
  const visible = report.cycles.slice(0, 8);
  const mean = report.meanErrorPct;
  return (
    <div className="mt-4">
      <div className="grid grid-cols-2 gap-3 min-[430px]:grid-cols-4">
        <AnalyticsStat
          label={tx("vehicle.analytics.rangePredictionCyclesStat")}
          value={String(report.gradedCount)}
        />
        <AnalyticsStat
          label={tx("vehicle.analytics.rangePredictionMeanError")}
          value={mean == null ? "—" : `${mean > 0 ? "+" : ""}${fmt(mean)} %`}
        />
        <AnalyticsStat
          label={tx("vehicle.analytics.rangePredictionPromised")}
          value={
            report.avgPredictedKmAt100 == null
              ? "—"
              : `${fmt(report.avgPredictedKmAt100)} km`
          }
        />
        <AnalyticsStat
          label={tx("vehicle.analytics.rangePredictionActual")}
          value={
            report.avgActualKmAt100 == null
              ? "—"
              : `${fmt(report.avgActualKmAt100)} km`
          }
        />
      </div>
      {report.trust ? (
        <p className="mt-4 rounded-2xl border border-border bg-white/[0.02] p-3 text-sm text-muted-foreground">
          {report.avgPredictedKmAt100 != null
            ? tx("vehicle.analytics.rangePredictionTrust", {
                factor: report.trust.factor.toFixed(2),
                count: report.trust.sampleCycles,
                promise: Math.round(report.avgPredictedKmAt100 / 10) * 10,
                corrected: Math.round(
                  (report.avgPredictedKmAt100 / 10) * 10 * report.trust.factor,
                ),
              })
            : tx("vehicle.analytics.rangePredictionTrustRecent", {
                factor: report.trust.factor.toFixed(2),
                count: report.trust.sampleCycles,
              })}
        </p>
      ) : null}
      <ul className="mt-4 space-y-1.5">
        {visible.map((cycle) => {
          const magnitude = Math.abs(cycle.errorPct);
          const tone =
            magnitude <= 7
              ? "text-emerald-600"
              : magnitude <= 15
                ? "text-amber-600"
                : "text-rose-600";
          return (
            <li
              key={`${cycle.promiseSessionId}:${cycle.nextSessionId}`}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm"
            >
              <span className="w-14 shrink-0 text-xs uppercase tracking-wide text-muted-foreground">
                {new Date(cycle.cycleEndedAt).toLocaleDateString(locale, {
                  month: "short",
                  day: "numeric",
                })}
              </span>
              <span className="min-w-0 flex-1 text-muted-foreground">
                {`${fmt(cycle.promiseKm)} km @ ${fmt(cycle.anchorSoc)} % → ${fmt(cycle.predictedKmAt100)} km`}
                {` · ${tx("vehicle.analytics.rangePredictionActualShort")} ${fmt(cycle.actualKmAt100)} km`}
              </span>
              <span className={`font-semibold tabular-nums ${tone}`}>
                {`${cycle.errorPct > 0 ? "+" : ""}${fmt(cycle.errorPct)} %`}
              </span>
            </li>
          );
        })}
      </ul>
      {report.cycles.length > visible.length ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {tx("vehicle.analytics.rangePredictionMore", {
            count: report.cycles.length - visible.length,
          })}
        </p>
      ) : null}
    </div>
  );
}
