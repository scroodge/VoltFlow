/**
 * Pure user-owned tariff-by-time-window domain: validation, timezone conversion and
 * time-proportional cost splitting across tariff windows.
 *
 * Kept self-contained (no runtime `@/` imports) so the Node test runner can load it
 * directly with `--experimental-strip-types`.
 */
import type {
  ChargingTariffType,
  SessionTariffSchedule,
  SessionTariffScheduleWindow,
  TariffBreakdownItem,
  TariffCostSplit,
} from "../../../types/database.ts";

export const DEFAULT_TARIFF_TIMEZONE = "Europe/Minsk";
export const MINUTES_PER_DAY = 24 * 60;

export type TariffWindowInput = {
  label?: string | null;
  startMinute: number;
  endMinute: number;
  pricePerKwh: number;
};

export type TariffWindowsValidation =
  | { ok: true }
  | { ok: false; error: "invalid_window" | "invalid_price" | "overlap" };

export type TariffWindowSourceRow = {
  user_provider_id: string | null;
  tariff_type: ChargingTariffType;
  label: string | null;
  start_minute: number;
  end_minute: number;
  price_per_kwh: number;
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Parse an `<input type="time">` value `HH:MM` into local minutes-of-day. */
export function parseTimeInputToMinute(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function minuteToTimeInput(minute: number): string {
  const safe = Math.max(
    0,
    Math.min(MINUTES_PER_DAY - 1, Math.round(Number.isFinite(minute) ? minute : 0)),
  );
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

function windowContainsMinute(
  window: Pick<SessionTariffScheduleWindow, "startMinute" | "endMinute">,
  minute: number,
): boolean {
  const { startMinute, endMinute } = window;
  if (startMinute === endMinute) return false;
  if (startMinute < endMinute) return minute >= startMinute && minute < endMinute;
  return minute >= startMinute || minute < endMinute;
}

function splitWindowIntervals(
  startMinute: number,
  endMinute: number,
): [number, number][] {
  if (startMinute < endMinute) return [[startMinute, endMinute]];
  return [
    [startMinute, MINUTES_PER_DAY],
    [0, endMinute],
  ];
}

export function tariffWindowsOverlap(
  a: Pick<SessionTariffScheduleWindow, "startMinute" | "endMinute">,
  b: Pick<SessionTariffScheduleWindow, "startMinute" | "endMinute">,
): boolean {
  for (const [aStart, aEnd] of splitWindowIntervals(a.startMinute, a.endMinute)) {
    for (const [bStart, bEnd] of splitWindowIntervals(b.startMinute, b.endMinute)) {
      if (Math.max(aStart, bStart) < Math.min(aEnd, bEnd)) return true;
    }
  }
  return false;
}

export function validateTariffWindows(
  windows: readonly TariffWindowInput[],
): TariffWindowsValidation {
  const valid: SessionTariffScheduleWindow[] = [];
  for (const window of windows) {
    const { startMinute, endMinute, pricePerKwh } = window;
    if (
      !Number.isInteger(startMinute) ||
      !Number.isInteger(endMinute) ||
      startMinute < 0 ||
      startMinute >= MINUTES_PER_DAY ||
      endMinute < 0 ||
      endMinute >= MINUTES_PER_DAY ||
      startMinute === endMinute
    ) {
      return { ok: false, error: "invalid_window" };
    }
    if (!isFiniteNumber(pricePerKwh) || pricePerKwh < 0) {
      return { ok: false, error: "invalid_price" };
    }
    const candidate = { startMinute, endMinute, pricePerKwh, label: null };
    if (valid.some((existing) => tariffWindowsOverlap(existing, candidate))) {
      return { ok: false, error: "overlap" };
    }
    valid.push(candidate);
  }
  return { ok: true };
}

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}

export function resolveScheduleTimezone(timezone: unknown): string {
  return isValidTimeZone(timezone) ? timezone : DEFAULT_TARIFF_TIMEZONE;
}

function normalizeWindow(raw: {
  label?: unknown;
  startMinute?: unknown;
  endMinute?: unknown;
  start_minute?: unknown;
  end_minute?: unknown;
  pricePerKwh?: unknown;
  price_per_kwh?: unknown;
}): SessionTariffScheduleWindow | null {
  const startMinute = Number(raw.startMinute ?? raw.start_minute);
  const endMinute = Number(raw.endMinute ?? raw.end_minute);
  const pricePerKwh = Number(raw.pricePerKwh ?? raw.price_per_kwh);
  if (
    !Number.isInteger(startMinute) ||
    !Number.isInteger(endMinute) ||
    startMinute < 0 ||
    startMinute >= MINUTES_PER_DAY ||
    endMinute < 0 ||
    endMinute >= MINUTES_PER_DAY ||
    startMinute === endMinute ||
    !Number.isFinite(pricePerKwh) ||
    pricePerKwh < 0
  ) {
    return null;
  }
  const label =
    typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : null;
  return { label, startMinute, endMinute, pricePerKwh };
}

/**
 * Build an immutable session schedule snapshot from user-owned window rows for one
 * price source (`userProviderId` null = profile custom/default source). Returns null
 * when that source has no windows, which means the flat base price applies.
 */
export function buildTariffScheduleSnapshot({
  rows,
  userProviderId,
  tariffType,
  basePricePerKwh,
  timezone,
}: {
  rows: readonly TariffWindowSourceRow[];
  userProviderId: string | null;
  tariffType: ChargingTariffType;
  basePricePerKwh: number;
  timezone: unknown;
}): SessionTariffSchedule | null {
  const windows = rows
    .filter(
      (row) =>
        (row.user_provider_id ?? null) === (userProviderId ?? null) &&
        row.tariff_type === tariffType,
    )
    .map((row) =>
      normalizeWindow({
        label: row.label,
        startMinute: row.start_minute,
        endMinute: row.end_minute,
        pricePerKwh: row.price_per_kwh,
      }),
    )
    .filter((window): window is SessionTariffScheduleWindow => window != null);
  if (windows.length === 0) return null;
  return {
    timezone: resolveScheduleTimezone(timezone),
    basePricePerKwh:
      isFiniteNumber(basePricePerKwh) && basePricePerKwh >= 0 ? basePricePerKwh : 0,
    windows,
  };
}

/** Normalize a JSONB snapshot read back from `charging_sessions.tariff_schedule`. */
export function normalizeTariffSchedule(
  raw: unknown,
): SessionTariffSchedule | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const basePrice = Number(source.basePricePerKwh ?? source.base_price_per_kwh);
  const windowsRaw = Array.isArray(source.windows) ? source.windows : [];
  const windows = windowsRaw
    .map((item) =>
      item && typeof item === "object"
        ? normalizeWindow(item as Record<string, unknown>)
        : null,
    )
    .filter((window): window is SessionTariffScheduleWindow => window != null);
  if (windows.length === 0) return null;
  return {
    timezone: resolveScheduleTimezone(source.timezone),
    basePricePerKwh: Number.isFinite(basePrice) && basePrice >= 0 ? basePrice : 0,
    windows,
  };
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  const key = resolveScheduleTimezone(timezone);
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: key,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(key, formatter);
  }
  return formatter;
}

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function zonedPartsAt(utcMs: number, timezone: string): ZonedParts {
  const parts = formatterFor(timezone).formatToParts(new Date(utcMs));
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    const value = Number(part.value);
    if (!Number.isFinite(value)) continue;
    switch (part.type) {
      case "year":
        year = value;
        break;
      case "month":
        month = value;
        break;
      case "day":
        day = value;
        break;
      case "hour":
        hour = value % 24;
        break;
      case "minute":
        minute = value;
        break;
      case "second":
        second = value;
        break;
    }
  }
  return { year, month, day, hour, minute, second };
}

/** Local minutes-of-day (0–1439) at an absolute UTC instant. */
export function localMinuteOfDayAt(utcMs: number, timezone: string): number {
  const parts = zonedPartsAt(utcMs, timezone);
  return parts.hour * 60 + parts.minute;
}

/** Days since 1970-01-01 for the local civil date at an absolute UTC instant. */
export function localDayIndexAt(utcMs: number, timezone: string): number {
  const parts = zonedPartsAt(utcMs, timezone);
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000);
}

/** Offset (local wall clock minus UTC) in ms at an absolute instant. */
function timezoneOffsetMsAt(utcMs: number, timezone: string): number {
  const parts = zonedPartsAt(utcMs, timezone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Partition the absolute interval at timezone-offset transitions. IANA
 * timezone changes are separated by much more than the six-hour probe step;
 * binary search locates each change without assuming a one-hour DST shift.
 */
function timezoneOffsetSegments(start: number, end: number, timezone: string) {
  const segments: { start: number; end: number; offset: number }[] = [];
  const probeStep = 6 * 3_600_000;
  let segmentStart = start;
  let offset = timezoneOffsetMsAt(start, timezone);
  let cursor = start;
  while (cursor < end) {
    const probe = Math.min(end, cursor + probeStep);
    const nextOffset = timezoneOffsetMsAt(probe, timezone);
    if (nextOffset !== offset) {
      let low = cursor;
      let high = probe;
      // Intl exposes whole-second offsets; locate the first changed instant.
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (timezoneOffsetMsAt(middle, timezone) === offset) low = middle;
        else high = middle;
      }
      segments.push({ start: segmentStart, end: high, offset });
      segmentStart = high;
      offset = nextOffset;
    }
    cursor = probe;
  }
  if (segmentStart < end) segments.push({ start: segmentStart, end, offset });
  return segments;
}

type PricePoint = {
  kind: "base" | "window";
  label: string | null;
  startMinute: number | null;
  endMinute: number | null;
  pricePerKwh: number;
};

function validScheduleWindows(
  schedule: SessionTariffSchedule,
): SessionTariffScheduleWindow[] {
  const windows: SessionTariffScheduleWindow[] = [];
  for (const window of schedule.windows ?? []) {
    const normalized = normalizeWindow(window);
    if (normalized) windows.push(normalized);
  }
  return windows;
}

function pricePointAtMinute(
  windows: readonly SessionTariffScheduleWindow[],
  basePricePerKwh: number,
  minute: number,
): PricePoint {
  for (const window of windows) {
    if (windowContainsMinute(window, minute)) {
      return {
        kind: "window",
        label: window.label,
        startMinute: window.startMinute,
        endMinute: window.endMinute,
        pricePerKwh: window.pricePerKwh,
      };
    }
  }
  return {
    kind: "base",
    label: null,
    startMinute: null,
    endMinute: null,
    pricePerKwh: basePricePerKwh,
  };
}

export function schedulePriceAtMinute(
  schedule: SessionTariffSchedule | null | undefined,
  minuteOfDay: number,
): number {
  return schedulePriceAtMinuteWithBase(schedule, minuteOfDay);
}

function schedulePriceAtMinuteWithBase(
  schedule: SessionTariffSchedule | null | undefined,
  minuteOfDay: number,
): number {
  const base =
    schedule && isFiniteNumber(schedule.basePricePerKwh) && schedule.basePricePerKwh >= 0
      ? schedule.basePricePerKwh
      : 0;
  if (!schedule) return base;
  const minute =
    ((Math.round(minuteOfDay) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return pricePointAtMinute(validScheduleWindows(schedule), base, minute).pricePerKwh;
}

/** Price that applies at an absolute instant's local minute-of-day. */
export function schedulePriceAtMs(
  schedule: SessionTariffSchedule | null | undefined,
  utcMs: number,
): number {
  if (!Number.isFinite(utcMs)) return schedulePriceAtMinute(schedule, 0);
  const base =
    schedule && isFiniteNumber(schedule.basePricePerKwh) && schedule.basePricePerKwh >= 0
      ? schedule.basePricePerKwh
      : 0;
  if (!schedule) return base;
  const timezone = resolveScheduleTimezone(schedule.timezone);
  return pricePointAtMinute(
    validScheduleWindows(schedule),
    base,
    localMinuteOfDayAt(utcMs, timezone),
  ).pricePerKwh;
}

function splitItemKey(point: PricePoint): string {
  if (point.kind === "base") return "base";
  return `window:${point.startMinute}:${point.endMinute}:${point.label ?? ""}:${point.pricePerKwh}`;
}

/**
 * Allocate `energyKwh` over `[startedAtMs, endedAtMs]` proportionally to time spent
 * in each local tariff window (uncovered time uses the base price), then sum cost.
 * Pure and deterministic for a fixed schedule + interval + energy.
 */
export function splitChargingCostBySchedule({
  schedule,
  startedAtMs,
  endedAtMs,
  energyKwh,
}: {
  schedule: SessionTariffSchedule | null | undefined;
  startedAtMs: number;
  endedAtMs: number;
  energyKwh: number;
}): TariffCostSplit {
  const energy =
    Number.isFinite(energyKwh) && energyKwh > 0 ? energyKwh : 0;
  const base =
    schedule && isFiniteNumber(schedule.basePricePerKwh) && schedule.basePricePerKwh >= 0
      ? schedule.basePricePerKwh
      : 0;
  const timezone = resolveScheduleTimezone(schedule?.timezone);
  const windows = schedule ? validScheduleWindows(schedule) : [];

  const startValid = Number.isFinite(startedAtMs);
  const startMinute = startValid ? localMinuteOfDayAt(startedAtMs, timezone) : 0;
  const degenerate =
    !startValid || !Number.isFinite(endedAtMs) || endedAtMs <= startedAtMs;

  if (degenerate) {
    const point = pricePointAtMinute(windows, base, startMinute);
    const totalCost = energy * point.pricePerKwh;
    return {
      totalEnergyKwh: energy,
      totalCost,
      weightedPricePerKwh: point.pricePerKwh,
      items: [
        {
          ...point,
          seconds: 0,
          energyKwh: energy,
          cost: totalCost,
        },
      ],
    };
  }

  const totalMs = endedAtMs - startedAtMs;
  const boundaries = new Set<number>([startedAtMs, endedAtMs]);
  const boundaryMinutes = new Set<number>([0]);
  for (const window of windows) {
    boundaryMinutes.add(window.startMinute);
    boundaryMinutes.add(window.endMinute);
  }
  // Enumerate each local boundary within every constant-offset segment.
  // Repeated wall times have two UTC instants; nonexistent times have none.
  // Offset transitions themselves are boundaries because a local price can
  // change when the clock jumps even without crossing a configured endpoint.
  for (const segment of timezoneOffsetSegments(startedAtMs, endedAtMs, timezone)) {
    boundaries.add(segment.start);
    boundaries.add(segment.end);
    const startDay = Math.floor((segment.start + segment.offset) / 86_400_000);
    const endDay = Math.floor((segment.end + segment.offset) / 86_400_000);
    for (let day = startDay; day <= endDay; day++) {
      for (const minute of boundaryMinutes) {
        const boundaryMs = day * 86_400_000 + minute * 60_000 - segment.offset;
        if (boundaryMs > segment.start && boundaryMs < segment.end) {
          boundaries.add(boundaryMs);
        }
      }
    }
  }
  const ordered = [...boundaries].sort((a, b) => a - b);

  const items = new Map<string, TariffBreakdownItem>();
  let totalCost = 0;
  for (let index = 0; index + 1 < ordered.length; index++) {
    const segmentStart = ordered[index]!;
    const segmentEnd = ordered[index + 1]!;
    const segmentMs = segmentEnd - segmentStart;
    if (segmentMs <= 0) continue;
    const midpoint = segmentStart + segmentMs / 2;
    const point = pricePointAtMinute(
      windows,
      base,
      localMinuteOfDayAt(midpoint, timezone),
    );
    const segmentEnergy = energy * (segmentMs / totalMs);
    const segmentCost = segmentEnergy * point.pricePerKwh;
    totalCost += segmentCost;
    const key = splitItemKey(point);
    const existing = items.get(key);
    if (existing) {
      existing.seconds += segmentMs / 1000;
      existing.energyKwh += segmentEnergy;
      existing.cost += segmentCost;
    } else {
      items.set(key, {
        ...point,
        seconds: segmentMs / 1000,
        energyKwh: segmentEnergy,
        cost: segmentCost,
      });
    }
  }

  const totalEnergySum = [...items.values()].reduce(
    (sum, item) => sum + item.energyKwh,
    0,
  );
  const weightedPricePerKwh =
    totalEnergySum > 0 ? totalCost / totalEnergySum : schedulePriceAtMinuteWithBase(schedule, startMinute);

  return {
    totalEnergyKwh: totalEnergySum,
    totalCost,
    weightedPricePerKwh,
    items: [...items.values()],
  };
}

/**
 * Cap a session's priced interval at the wall-clock moment the target SOC was reached
 * (assuming the configured charger rate) when the achieved SOC confirms completion.
 * Prevents an idle tail after a completed charge from being priced in a later window.
 */
export function capChargeIntervalEndMs({
  startedAtMs,
  intervalEndMs,
  startPercent,
  targetPercent,
  chargerPowerKw,
  batteryCapacityKwh,
  achievedPercent,
}: {
  startedAtMs: number;
  intervalEndMs: number;
  startPercent: number;
  targetPercent: number;
  chargerPowerKw: number;
  batteryCapacityKwh: number;
  achievedPercent?: number | null;
}): number {
  if (
    !Number.isFinite(startedAtMs) ||
    !Number.isFinite(intervalEndMs) ||
    intervalEndMs <= startedAtMs ||
    achievedPercent == null ||
    !Number.isFinite(achievedPercent) ||
    achievedPercent + 1e-9 < targetPercent ||
    !isFiniteNumber(chargerPowerKw) ||
    chargerPowerKw <= 0 ||
    !isFiniteNumber(batteryCapacityKwh) ||
    batteryCapacityKwh <= 0 ||
    !isFiniteNumber(startPercent) ||
    !isFiniteNumber(targetPercent)
  ) {
    return intervalEndMs;
  }
  const percentPerSecond = (chargerPowerKw / batteryCapacityKwh) * (100 / 3600);
  if (!(percentPerSecond > 0)) return intervalEndMs;
  const activeSeconds = Math.max(0, (targetPercent - startPercent) / percentPerSecond);
  return Math.min(intervalEndMs, startedAtMs + activeSeconds * 1000);
}

function windowsEqual(
  a: readonly SessionTariffScheduleWindow[],
  b: readonly SessionTariffScheduleWindow[],
): boolean {
  if (a.length !== b.length) return false;
  const key = (window: SessionTariffScheduleWindow) =>
    `${window.startMinute}:${window.endMinute}:${window.pricePerKwh}:${window.label ?? ""}`;
  const sortedA = [...a].map(key).sort();
  const sortedB = [...b].map(key).sort();
  return sortedA.every((value, index) => value === sortedB[index]);
}

/** Schedule identity for continuation merges — compare windows/base/timezone, not the
 *  weighted-average stored price (which differs per session duration). */
export function tariffSchedulesEqual(
  a: SessionTariffSchedule | null | undefined,
  b: SessionTariffSchedule | null | undefined,
): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  const baseA =
    isFiniteNumber(a.basePricePerKwh) && a.basePricePerKwh >= 0 ? a.basePricePerKwh : 0;
  const baseB =
    isFiniteNumber(b.basePricePerKwh) && b.basePricePerKwh >= 0 ? b.basePricePerKwh : 0;
  if (Math.abs(baseA - baseB) > 1e-6) return false;
  if (resolveScheduleTimezone(a.timezone) !== resolveScheduleTimezone(b.timezone)) {
    return false;
  }
  return windowsEqual(validScheduleWindows(a), validScheduleWindows(b));
}
