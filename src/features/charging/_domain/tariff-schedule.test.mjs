import test from "node:test";
import assert from "node:assert/strict";

import {
  buildTariffScheduleSnapshot,
  capChargeIntervalEndMs,
  localMinuteOfDayAt,
  minuteToTimeInput,
  normalizeTariffSchedule,
  parseTimeInputToMinute,
  schedulePriceAtMinute,
  schedulePriceAtMs,
  splitChargingCostBySchedule,
  tariffSchedulesEqual,
  tariffWindowsOverlap,
  validateTariffWindows,
} from "./tariff-schedule.ts";
import {
  deriveChargingState,
  deriveSessionProgressFromSoc,
  scheduleAwareCost,
} from "./charging-math.ts";

const schedule = (overrides = {}) => ({
  timezone: "Europe/Minsk",
  basePricePerKwh: 0.2,
  windows: [
    { label: "Day", startMinute: 7 * 60, endMinute: 23 * 60, pricePerKwh: 0.3 },
    { label: "Night", startMinute: 23 * 60, endMinute: 7 * 60, pricePerKwh: 0.1 },
  ],
  ...overrides,
});

const assertClose = (actual, expected, tolerance = 1e-9) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${expected}, got ${actual}`,
  );
};

test("validates window shape, prices and overlaps including midnight wrap", () => {
  assert.deepEqual(
    validateTariffWindows([
      { startMinute: 420, endMinute: 1380, pricePerKwh: 0.3 },
      { startMinute: 1380, endMinute: 420, pricePerKwh: 0.1 },
    ]),
    { ok: true },
  );
  assert.deepEqual(
    validateTariffWindows([
      { startMinute: 0, endMinute: 0, pricePerKwh: 0.1 },
    ]),
    { ok: false, error: "invalid_window" },
  );
  assert.deepEqual(
    validateTariffWindows([
      { startMinute: 0, endMinute: 60, pricePerKwh: -1 },
    ]),
    { ok: false, error: "invalid_price" },
  );
  assert.deepEqual(
    validateTariffWindows([
      { startMinute: 1380, endMinute: 420, pricePerKwh: 0.1 },
      { startMinute: 400, endMinute: 500, pricePerKwh: 0.2 },
    ]),
    { ok: false, error: "overlap" },
  );
  assert.equal(
    tariffWindowsOverlap(
      { startMinute: 1380, endMinute: 60 },
      { startMinute: 30, endMinute: 120 },
    ),
    true,
  );
  assert.equal(
    tariffWindowsOverlap(
      { startMinute: 420, endMinute: 480 },
      { startMinute: 500, endMinute: 560 },
    ),
    false,
  );
});

test("parses and formats time inputs and converts local minutes in a timezone", () => {
  assert.equal(parseTimeInputToMinute("07:30"), 450);
  assert.equal(parseTimeInputToMinute("23:00"), 1380);
  assert.equal(parseTimeInputToMinute("24:00"), null);
  assert.equal(parseTimeInputToMinute("7:5"), null);
  assert.equal(minuteToTimeInput(450), "07:30");
  assert.equal(minuteToTimeInput(1380), "23:00");
  // Europe/Minsk is UTC+3 all year.
  assert.equal(
    localMinuteOfDayAt(Date.parse("2026-01-01T18:00:00Z"), "Europe/Minsk"),
    21 * 60,
  );
  assert.equal(schedulePriceAtMs(schedule(), Date.parse("2026-01-01T18:00:00Z")), 0.3);
  assert.equal(schedulePriceAtMs(schedule(), Date.parse("2026-01-01T20:00:00Z")), 0.1);
  assert.equal(schedulePriceAtMinute(schedule(), 23 * 60), 0.1);
  assert.equal(schedulePriceAtMinute(schedule(), 7 * 60), 0.3);
});

test("builds immutable snapshots and normalizes stored JSON", () => {
  const rows = [
    {
      user_provider_id: null,
      tariff_type: "home",
      label: "Night",
      start_minute: 1380,
      end_minute: 420,
      price_per_kwh: 0.1,
    },
    {
      user_provider_id: "provider-1",
      tariff_type: "home",
      label: "Wrong owner",
      start_minute: 0,
      end_minute: 600,
      price_per_kwh: 0.9,
    },
  ];
  const snapshot = buildTariffScheduleSnapshot({
    rows,
    userProviderId: null,
    tariffType: "home",
    basePricePerKwh: 0.2,
    timezone: "Europe/Minsk",
  });
  assert.ok(snapshot);
  rows[0].price_per_kwh = 9;
  rows.push({ ...rows[0], label: "Added later" });
  assert.deepEqual(snapshot, {
    timezone: "Europe/Minsk",
    basePricePerKwh: 0.2,
    windows: [
      { label: "Night", startMinute: 1380, endMinute: 420, pricePerKwh: 0.1 },
    ],
  });
  assert.deepEqual(normalizeTariffSchedule(JSON.parse(JSON.stringify(snapshot))), snapshot);
  assert.equal(
    buildTariffScheduleSnapshot({
      rows: [rows[1]],
      userProviderId: null,
      tariffType: "home",
      basePricePerKwh: 0.2,
      timezone: "Europe/Minsk",
    }),
    null,
  );
  assert.equal(normalizeTariffSchedule(null), null);
  assert.equal(normalizeTariffSchedule({ windows: [] }), null);
});

test("same-window energy is priced at that window rate", () => {
  const split = splitChargingCostBySchedule({
    schedule: schedule(),
    startedAtMs: Date.parse("2026-01-01T06:00:00Z"), // 09:00 local
    endedAtMs: Date.parse("2026-01-01T08:00:00Z"), // 11:00 local
    energyKwh: 10,
  });
  assertClose(split.totalEnergyKwh, 10);
  assertClose(split.totalCost, 3);
  assertClose(split.weightedPricePerKwh, 0.3);
  assert.equal(split.items.length, 1);
  assert.equal(split.items[0].label, "Day");
  assertClose(split.items[0].seconds, 7200);
});

test("splits cost proportionally across a tariff boundary", () => {
  // 21:00–01:00 local: 2 h day at 0.3 + 2 h night at 0.1.
  const split = splitChargingCostBySchedule({
    schedule: schedule(),
    startedAtMs: Date.parse("2026-01-01T18:00:00Z"),
    endedAtMs: Date.parse("2026-01-01T22:00:00Z"),
    energyKwh: 10,
  });
  assertClose(split.totalEnergyKwh, 10);
  assertClose(split.totalCost, 2.0);
  assertClose(split.weightedPricePerKwh, 0.2);
  assert.equal(split.items.length, 2);
  assertClose(split.items[0].energyKwh, 5);
  assertClose(split.items[1].energyKwh, 5);
  assertClose(
    split.items.reduce((sum, item) => sum + item.cost, 0),
    split.totalCost,
  );
  assertClose(
    split.items.reduce((sum, item) => sum + item.energyKwh, 0),
    split.totalEnergyKwh,
  );
});

test("handles midnight wrap and uncovered gaps using the base price", () => {
  const wrap = splitChargingCostBySchedule({
    schedule: schedule(),
    startedAtMs: Date.parse("2026-01-01T20:00:00Z"), // 23:00 local
    endedAtMs: Date.parse("2026-01-02T02:00:00Z"), // 05:00 local
    energyKwh: 12,
  });
  assertClose(wrap.totalCost, 1.2);
  assertClose(wrap.weightedPricePerKwh, 0.1);
  assert.equal(wrap.items[0].label, "Night");

  const gap = splitChargingCostBySchedule({
    schedule: schedule({ windows: [schedule().windows[1]] }),
    startedAtMs: Date.parse("2026-01-01T19:00:00Z"), // 22:00 local
    endedAtMs: Date.parse("2026-01-01T23:00:00Z"), // 02:00 local
    energyKwh: 10,
  });
  // 22:00–23:00 base (0.2) + 23:00–02:00 night (0.1).
  assertClose(gap.totalCost, 2.5 * 0.2 + 7.5 * 0.1);
  assertClose(gap.weightedPricePerKwh, 0.125);
  assert.equal(gap.items.length, 2);
  assert.equal(gap.items.find((item) => item.kind === "base")?.pricePerKwh, 0.2);
});

test("multiple windows sum to total energy and cost; invalid intervals stay finite", () => {
  const multi = schedule({
    basePricePerKwh: 0.5,
    windows: [
      { label: "Early", startMinute: 0, endMinute: 120, pricePerKwh: 0.1 },
      { label: "Peak", startMinute: 600, endMinute: 720, pricePerKwh: 0.7 },
    ],
  });
  const split = splitChargingCostBySchedule({
    schedule: multi,
    startedAtMs: Date.parse("2026-01-01T00:00:00Z"), // 03:00 local (base)
    endedAtMs: Date.parse("2026-01-01T14:00:00Z"), // 17:00 local (23 h window? still contained)
    energyKwh: 11,
  });
  assertClose(split.totalEnergyKwh, 11);
  assertClose(
    split.items.reduce((sum, item) => sum + item.energyKwh, 0),
    11,
  );
  assertClose(
    split.items.reduce((sum, item) => sum + item.cost, 0),
    split.totalCost,
  );
  assertClose(split.weightedPricePerKwh, split.totalCost / 11);

  const zero = splitChargingCostBySchedule({
    schedule: schedule(),
    startedAtMs: Date.parse("2026-01-01T18:00:00Z"),
    endedAtMs: Date.parse("2026-01-01T18:00:00Z"),
    energyKwh: 4,
  });
  assertClose(zero.totalEnergyKwh, 4);
  assertClose(zero.totalCost, 1.2);
  assertClose(zero.weightedPricePerKwh, 0.3);

  const oneSecond = splitChargingCostBySchedule({
    schedule: schedule(),
    startedAtMs: Date.parse("2026-01-01T19:59:59Z"), // 22:59:59 local, day
    endedAtMs: Date.parse("2026-01-01T20:00:00Z"), // 23:00 local, night
    energyKwh: 1,
  });
  assertClose(oneSecond.totalEnergyKwh, 1);
  assert.ok(Number.isFinite(oneSecond.totalCost));
});

test("DST transition boundaries convert local wall times correctly", () => {
  const scheduleBerlin = {
    timezone: "Europe/Berlin",
    basePricePerKwh: 0.5,
    windows: [
      { label: "Night", startMinute: 0, endMinute: 60, pricePerKwh: 0.1 },
      { label: "Evening", startMinute: 240, endMinute: 300, pricePerKwh: 0.2 },
    ],
  };
  // 2026-03-29: clocks jump 02:00 → 03:00 local. 23:00Z–03:00Z is 4 elapsed hours:
  // 00–01 @0.1 (1 h), 01–03 + 03–04 base @0.5 (2 h), 04–05 @0.2 (1 h).
  const split = splitChargingCostBySchedule({
    schedule: scheduleBerlin,
    startedAtMs: Date.parse("2026-03-28T23:00:00Z"),
    endedAtMs: Date.parse("2026-03-29T03:00:00Z"),
    energyKwh: 12,
  });
  assertClose(split.totalEnergyKwh, 12);
  const base = split.items.find((item) => item.kind === "base");
  assertClose(base.seconds, 7200);
  assertClose(split.totalCost, 3 * 0.1 + 6 * 0.5 + 3 * 0.2);
});

test("schedule-aware math and target completion cap the priced interval", () => {
  const params = {
    startPercent: 20,
    targetPercent: 100,
    batteryCapacityKwh: 50,
    chargerPowerKw: 5, // 10 %/h → 8 h from 20 % to 100 %
    efficiencyPercent: 100,
    pricePerKwh: 0.2,
    tariffSchedule: schedule(),
    startedAtMs: Date.parse("2026-01-01T18:00:00Z"), // 21:00 local
  };
  // Stops 9 h after start: 21:00→05:00 day 2 h, night 6 h = target reached at 05:00.
  const progress = deriveSessionProgressFromSoc(params, 100, {
    endedAtMs: Date.parse("2026-01-02T06:00:00Z"), // 09:00 local, idle tail ignored
  });
  assert.equal(progress.chargedEnergyKwh, 40);
  assertClose(progress.estimatedCost, 40 * ((2 * 0.3 + 6 * 0.1) / 8));
  assertClose(progress.weightedPricePerKwh, 0.15);

  const state = deriveChargingState(params, params.startedAtMs, Date.parse("2026-01-02T06:00:00Z"));
  assert.equal(state.currentPercent, 100);
  assert.equal(state.chargedEnergyKwh, 40);
  assertClose(state.estimatedCost, 6);
  assertClose(state.weightedPricePerKwh, 0.15);

  const flat = scheduleAwareCost({
    energyKwh: 10,
    pricePerKwh: 0.4,
    tariffSchedule: null,
    startedAtMs: params.startedAtMs,
    endedAtMs: Date.parse("2026-01-02T06:00:00Z"),
  });
  assertClose(flat.estimatedCost, 4);
  assertClose(flat.weightedPricePerKwh, 0.4);

  // Without an observed end, below-target progress derives its own interval at the rate.
  const partial = deriveSessionProgressFromSoc(params, 30);
  assertClose(partial.chargedEnergyKwh, 5);
  assertClose(partial.estimatedCost, 5 * 0.3);
  assertClose(partial.weightedPricePerKwh, 0.3);

  const capped = capChargeIntervalEndMs({
    startedAtMs: params.startedAtMs,
    intervalEndMs: Date.parse("2026-01-02T06:00:00Z"),
    startPercent: 20,
    targetPercent: 100,
    chargerPowerKw: 5,
    batteryCapacityKwh: 50,
    achievedPercent: 100,
  });
  assert.equal(capped, Date.parse("2026-01-02T02:00:00Z"));
});

test("schedule equality compares windows/base/timezone and ignores stored average price", () => {
  const a = schedule();
  const b = {
    ...schedule(),
    windows: [...schedule().windows].reverse(),
  };
  assert.equal(tariffSchedulesEqual(a, b), true);
  assert.equal(tariffSchedulesEqual(null, null), true);
  assert.equal(tariffSchedulesEqual(a, null), false);
  assert.equal(
    tariffSchedulesEqual(a, schedule({ basePricePerKwh: 0.25 })),
    false,
  );
  assert.equal(
    tariffSchedulesEqual(a, schedule({ timezone: "UTC" })),
    false,
  );
  assert.equal(
    tariffSchedulesEqual(
      a,
      schedule({
        windows: [
          { ...schedule().windows[0], pricePerKwh: 0.31 },
          schedule().windows[1],
        ],
      }),
    ),
    false,
  );
});

test("a repeated DST hour prices both occurrences of a local tariff window", () => {
  const split = splitChargingCostBySchedule({
    schedule: { timezone: "Europe/Berlin", basePricePerKwh: 0.5,
      windows: [{ label: "Night", startMinute: 135, endMinute: 165, pricePerKwh: 0.1 }] },
    startedAtMs: Date.parse("2026-10-25T00:00:00Z"),
    endedAtMs: Date.parse("2026-10-25T02:00:00Z"),
    energyKwh: 12,
  });
  assertClose(split.totalEnergyKwh, 12);
  assertClose(split.totalCost, 3.6);
  assertClose(split.items.find((item) => item.kind === "window").seconds, 3600);
});

test("a spring DST jump starts the remaining portion of a tariff window at the jump", () => {
  const split = splitChargingCostBySchedule({
    schedule: { timezone: "Europe/Berlin", basePricePerKwh: 0.5,
      windows: [{ label: "Night", startMinute: 135, endMinute: 195, pricePerKwh: 0.1 }] },
    startedAtMs: Date.parse("2026-03-29T00:00:00Z"),
    endedAtMs: Date.parse("2026-03-29T02:00:00Z"),
    energyKwh: 12,
  });
  assertClose(split.totalEnergyKwh, 12);
  assertClose(split.totalCost, 5.4);
  assertClose(split.items.find((item) => item.kind === "window").seconds, 900);
});

test("DST offset changes need not be a whole hour (Lord Howe)", () => {
  const split = splitChargingCostBySchedule({
    schedule: { timezone: "Australia/Lord_Howe", basePricePerKwh: 0.5,
      windows: [{ label: "Night", startMinute: 100, endMinute: 110, pricePerKwh: 0.1 }] },
    // 01:30–02:00 repeats on the April fall-back by 30 minutes.
    startedAtMs: Date.parse("2026-04-04T14:30:00Z"),
    endedAtMs: Date.parse("2026-04-04T15:30:00Z"),
    energyKwh: 6,
  });
  assertClose(split.totalEnergyKwh, 6);
  assertClose(split.totalCost, 2.2);
  assertClose(split.items.find((item) => item.kind === "window").seconds, 1200);
});
