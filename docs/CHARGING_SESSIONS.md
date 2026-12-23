# Charging sessions

This document defines the public behavior of `charging_sessions`. See also
[telemetry storage](../supabase/TELEMETRY.md).

## Ownership and writers

| Source | Responsibility |
| --- | --- |
| User in the PWA | Starts/stops sessions and writes live progress while the charging screen is active. |
| Vehicle telemetry ingest | Creates or closes automatic sessions; it does not write per-second progress. |
| Reconciliation | Repairs inconsistent closed sessions from persisted vehicle telemetry. |
| Provider correction | Replaces a finished session's energy/cost with user-entered, provider-billed figures. See below. |
| Manual entry | Creates a whole session the ingest pipeline never detected, from receipt figures. See below. |

Telemetry history is append-only. Session progress is shared through the normal
authenticated data channel.

## Source-of-truth priority

For SOC, energy, and cost, use:

```text
fresh live SOC (up to 90 seconds) > in-session telemetry > time-based estimate
```

Time-based math is a fallback for display and persistence only. It must not replace fresh
vehicle data or complete a session while fresh live SOC is available.

Live SOC freshness requires both the measurement timestamp (`device_time`) and receipt
timestamp (`received_at`) to be within 90 seconds of server/browser time. A measurement
or receipt up to 30 seconds ahead is tolerated for clock skew; larger future jumps,
invalid timestamps, and missing measurement timestamps are not fresh live evidence.
Uploading an old measurement now therefore does not promote it to live SOC.

## Replay and concurrent delivery

Ordinary samples enter a tenant-and-vehicle-scoped pending queue in Postgres before
automatic charging processing. The queue deduplicates measurement timestamps and retains
only charging inputs, including Di+ gun state and the supplied tariff location. Snapshot-only
samples skip this queue. Charging facts are user-owned; the queue and versioned processing
cursor are app-managed operational data in Postgres. Consumed inputs are deleted on commit.

The TypeScript planner orders measurements and ignores timestamps at or behind the committed
cursor. Automatic starts require measurements within three minutes of server time; timestamps
more than 30 seconds ahead cannot advance the cursor. Delayed measurements may close an open
session only when measured at or after its start. They cannot create a historical session.

A short database transaction compares the state version, car and open sessions before
committing session changes, counters, cursor and queue consumption together. Conflicts reload
and recompute, with bounded retries. Processing failures return a retryable application failure
even if telemetry persistence succeeded. Mate retains the batch and resends it; an ordinary
delivery for that vehicle also drains pending work. No separate background queue worker runs.

Rollout requires migration `20260911140000_charging_atomic_progression.sql` before the app
version using these RPCs. Drain old ingest requests during the switch: the previous processor
writes state and sessions separately and must not run concurrently with the atomic processor.
Rolling back the app requires the same drain; retain the queue for recovery on re-upgrade.

## Automatic session detection

**Starting and staying open are two different questions, answered by two different
predicates.** Di+ reports `is_charging` for as long as the gun is *connected*, not while
energy is flowing, so a single signal cannot serve both: strict enough to avoid phantom
sessions is strict enough to end real ones on a momentary zero reading.

Starting a session (`isMateAutoSessionCharging`) requires all of the following:

- `charge_power_kw > 0.1 kW` — **real measured power, with no `is_charging` fallback**;
- the vehicle is parked (`speed_kmh ≤ 5`);
- four consecutive charging samples in the recent three-minute ingest window;
- a vehicle alias matching the authenticated telemetry stream.

Traction `power_kw` is never a charging signal. Gun state is deliberately *not* consulted
when starting: on car `way` it reads `1` ("unplugged") for the majority of genuine charging
samples, so real measured power must win outright.

Keeping an open session alive (`isMateAutoSessionChargingSustained`) is deliberately more
tolerant: real power, or `is_charging` while the gun is not explicitly unplugged. Genuine
charges report the occasional zero or absent `charge_power_kw`, and ending a real session on
a couple of those is worse than holding it open a few minutes too long.

The server backdates an automatic start to the first charging sample. It uses the last suitable
idle SOC when that reading is at most 30 minutes old and no greater than the first charging SOC;
otherwise it uses the first charging sample's SOC. It never takes the confirming fourth sample as
the real start when earlier evidence exists. A plugged-in-but-idle sample counts as an idle
reading, so a car left on a delayed-start charger opens its session at the SOC it sat at.

An open session stops on any of:

- two consecutive non-charging samples;
- immediately after a drive-away above 5 km/h;
- `AUTO_CHARGING_ZERO_POWER_STALL_MS` (5 min) of *explicitly* zero `charge_power_kw`, at any
  SOC — the "charger stopped, gun still in" case;
- the frozen-reading check: SOC and charge power bit-identical for 10 minutes.

A stop timestamp can never precede its start timestamp.

The zero-power stall and the frozen-reading check are **not** redundant. The frozen check
needs SOC *and* power unchanged, and a parked car's SOC drifts *down* (100 → 99.9 → 99.8)
from standby draw, resetting it at every step; the stall watches power alone. A `null` power
reading is never treated as zero — no measurement is not the same as no energy, and firmware
that never populates `charge_power_kw` must not be auto-stopped by it.

## Energy and cost

Energy and cost are derived from SOC, battery capacity, and a tariff-specific efficiency:

```text
battery_kwh        = (current_percent - start_percent) / 100 * battery_capacity_kwh
charged_energy_kwh = battery_kwh / (efficiency_percent / 100)
estimated_cost     = charged_energy_kwh * price_per_kwh
```

Battery capacity is stored per car. Efficiency is stored per tariff: a typical value is
about 98% for AC and 90% for fast DC. The BMS energy counter is diagnostic only and must
not calculate cost or the primary charging-power display.

### Tariff by time windows

Users can configure local time windows with their own price in Settings →
`user_tariff_time_windows` (Postgres, RLS `auth.uid() = user_id`), keyed by price source
(`user_provider_id`, or null for the profile custom defaults) and tariff type. Windows are
`[start_minute, end_minute)` in `profiles.timezone`; `start > end` wraps past midnight,
gaps use the source base price, and windows for one source + tariff type may not overlap.

When a session starts, the resolved windows are snapshotted into
`charging_sessions.tariff_schedule` (`{timezone, basePricePerKwh, windows}`), so later
settings edits never rewrite closed history. Manual price entry, location
`price_per_kwh_override`, manual receipts, and provider corrections bypass splitting.
A user can explicitly reprice an existing session from the current windows in the
session tariff correction form (**Apply time-of-day tariff**), which replaces that
session's snapshot and recomputes its weighted price and cost.

For a scheduled session, cost is allocated time-proportionally over the actual charge
interval `[started_at, effective end]`: `energy_i = charged_energy_kwh × seconds_i /
totalSeconds`, cost = Σ `energy_i × price_i`. The effective end is the stop time capped at
the moment the target SOC was reached (or, for an open row, `min(now, derived
completion)`), so an idle tail after completion is not priced in a later window. The
stored `price_per_kwh` becomes the weighted average (`total cost / charged_energy_kwh`) so
history totals and corrections stay scalar; the pure implementation is
`src/features/charging/_domain/tariff-schedule.ts` and the snapshot/table migration is
`20261223120000_user_tariff_time_windows.sql`.

## Reconciliation

Reconciliation repairs recent completed sessions when timestamps are invalid, stored
energy/cost conflicts with SOC-based grid energy, or a live telemetry maximum disproves a
time-only result. It uses vehicle telemetry rather than a previously persisted display
value.

## Provider corrections & learned efficiency

A finished session (`completed` or `stopped`) can be corrected with the provider's billed
kWh and total amount paid via `correctChargingSessionEnergy`
(`src/features/charging/corrections-actions.ts`). Only energy/cost/price are editable — SOC and
timestamps stay telemetry-derived, since they define the session's analysis window. The
correction:

- writes `charged_energy_kwh`, `estimated_cost`, and a derived `price_per_kwh` onto the
  session, and sets `energy_overridden = true` plus `energy_corrected_at` (this is the
  first runtime writer of `energy_overridden`; reconciliation already skips energy/cost
  writes on any session with that flag, so the correction is safe from being overwritten);
- inverts the energy formula above (`measuredEfficiencyForSession` in
  `src/lib/charging-efficiency-learning.ts`) to compute that session's measured
  efficiency, and snapshots average battery temperature, outside temperature, and charge
  power from the session's telemetry window into `charging_efficiency_observations` — at
  correction time, not lazily, because telemetry is purged by retention (see
  [telemetry storage](../supabase/TELEMETRY.md)) and would not survive to be recomputed
  later.

Observations are aggregated per car and per efficiency group (AC covers `home` +
`commercial_ac`, mapping to `cars.default_efficiency_percent`; `fast_dc` has its own
`cars.fast_dc_efficiency_percent`). `suggestEfficiency` surfaces a suggested value — the
median of the most recent 10 observations — only once there are at least 3 observations,
they agree within a 5-point spread, and the suggestion differs from the configured value
by at least 1 point. A suggestion is never applied automatically: it is shown with its
evidence (sample count, spread, average temperatures) next to the relevant field in car
settings, and the user applies it with `applySuggestedEfficiency`
(`src/actions/cars.ts`). Temperature/power context is stored for future analysis but does
not yet drive a temperature-bucketed model — v1 is one value per car per efficiency group.

## Manual entry for missed sessions

Automatic detection is deliberately conservative — four consecutive charging samples within
three minutes, vehicle parked, plausible gun state. When the Mate app is closed, the head
unit powers down mid-charge, or the gun state is misreported, a real charge produces **no
session row at all**. Provider correction cannot help there: it edits an existing row.

From the History tab's day view, "Add missing charge" opens a small form collecting only
what a receipt shows: **start time, end time, billed kWh, total paid**.

### Why fields are derived

`charging_sessions` requires `start_percent`, `current_percent`, `target_percent`,
`charger_power_kw` and `efficiency_percent` as NOT NULL, under
`check (start_percent < target_percent)`. A receipt has none of those, so
`deriveManualSessionFields` (`src/features/charging/_domain/manual-session.ts`)
reconstructs them:

| Field | Derived from |
| --- | --- |
| `charger_power_kw` | `billedKwh / durationHours`, clamped to `(0, 350]` |
| `tariff_type` | `resolveTariffTypeByPower(power)` — same band logic as a GPS-less auto session |
| `efficiency_percent` | `efficiencyPercentForTariff(car, tariffType)` — per tariff, not per car |
| SOC delta | `billedKwh × efficiency/100 ÷ battery_capacity_kwh × 100`, clamped to `[1, 100]` |
| `start_percent` | nearest telemetry SOC within ±10 min of the start time; `0` when none |
| `target_percent`, `current_percent` | `min(100, start + delta)`, sliding the window down if the gain would run past 100% |
| `price_per_kwh` | `totalCost / billedKwh` |
| `charged_energy_kwh`, `estimated_cost` | exactly as entered |
| `status` | `completed` |

Because the percent range is reconstructed rather than measured, the History cards show a
manual session's **SOC gain** (`+33%`) instead of a `start% → end%` pair. Presenting a
derived start and end as if telemetry had recorded them would be a lie the UI can't take
back.

### Two invariants

1. **`energy_overridden` is always set.** `sessionNeedsReconcile` returns false for such
   rows, so reconcile — which runs on every sessions-list load — leaves them alone. Without
   this the row would be recomputed from telemetry that was, by definition, too sparse to
   detect the charge in the first place.
2. **No efficiency observation is recorded.** Unlike `correctChargingSessionEnergy`, a
   manual entry writes **no** `charging_efficiency_observations` row. Its SOC delta was
   derived *from* the billed kWh using the configured efficiency, so feeding it back as a
   measurement would be circular and would corrupt learned efficiency.

An overlap guard rejects an entry whose window intersects an existing session for the same
car, since a duplicate would double-count in the day summary and every monthly total.

Manual rows carry `manual_entry = true`, which drives the "Manual" badge and scopes
`deleteManualChargingSession` — auto-detected sessions can never be deleted through it.

## Recovery from retained telemetry

When telemetry arrived before the owner created a cloud car profile, or after the normal
three-minute live-start window, it is retained but cannot create a live session. The History
page may offer a **recovery candidate** for a matching car only when retained telemetry has a
closed, parked run of at least four real `charge_power_kw > 0.1` measurements with plausible,
rising SOC, followed by an explicit non-charging sample. If the next sample arrives after more
than the three-minute gap (car asleep/offline), the session ends at the **last charging
sample**, never at that distant reading. A candidate must also last **at least 5 minutes**
and gain **at least 1% SOC**: a plug-in blip (seen on prod: 57 s, +0.1%) is not history, which
matters most for the automatic path below because nobody confirms it. Candidates found on demand are not stored until the
owner confirms an import.

**Automatic recovery of late deliveries.** A car that is offline or asleep keeps sampling and
flushes the backlog when it reconnects, so the charge is persisted in telemetry but every
sample is older than the live start window. After each ingest batch
(`recoverLateChargesForBatch`, called from `POST /api/bydmate/telemetry` after the live
planner), if any non-`live_only` sample was received more than three minutes after its
`device_time`, the closed-window detector re-scans that vehicle's persisted samples from 12 h
before the earliest late sample to the newest sample in the batch, and inserts every closed,
non-overlapping candidate through the same guarded insert as the History import
(`insertRecoveredSession`). A charge still open at the end of the range is never imported; the
live path owns it. The step is best-effort — a failure is logged and never fails the request or
makes the device re-send a stored batch — and the History card stays as the manual fallback for
older data or accounts that had no car at the time. Deleting a recovered session does not
re-create it: only a batch's own range is scanned, and ingest de-duplicates samples.

An imported row has `session_origin = 'telemetry_recovered'`, measured SOC and derived
SOC-based grid energy. Its tariff cost is an estimate using the current tariff and may be
corrected later. It is not a receipt/manual entry (`manual_entry = false`) and remains eligible
for normal reconciliation. `recovery_key` makes the import idempotent, while the usual overlap
guard prevents a duplicate with an existing session. The feature does not relax the live
three-minute auto-start rule.

### Charging across a station pause

After a live close or a late recovery creates a closed row, ingest checks its adjacent
sessions for the same car. A recovered session's original stop is available in its
`recovery_key`. A continuation requires power to resume within five minutes, a measured
zero-power pause, continuous parked telemetry with the gun connected while power is off,
and SOC that rises only with measured charging power. The tariff and efficiency must match
— when either row carries a tariff schedule snapshot, schedule identity (timezone, base
price, windows) is compared instead of the per-session weighted-average price, and the
merged interval is re-split over its full bounds. An open row, a manual entry, an edited
tariff, or provider-corrected energy is ineligible.

The merge preserves the first row's ID, uses the final powered measurement to set the
end and SOC, and retires the continuation row in the same transaction. It checks that
the two rows are unchanged and that no third session intersects the merged window.
Repeated delivery cannot add the continuation's energy again. Reconciliation also caps
its telemetry and live SOC by the original recovery stop and the next session's start.
The service-role merge RPC in `20261123110000_charging_session_continuations.sql` must be
available before deploying the ingest adapter.

## End-of-charge range promise capture

The same close hook also freezes the *range predictions* made at the top of a charge, so the
next discharge cycle can be graded against them ("how true was the forecast, what went wrong"
— phase 2). Raw samples are pruned (30 d free / 365 d premium), so the promise must be
captured at close or it is lost (migration `20261006180000`):

| Column | Written by | Meaning |
| --- | --- | --- |
| `end_range_est_km` | `bydmate_capture_session_end_delta()` (SQL) | The car's own `telemetry.range_est_km` on the last in-window charging sample that also carries SOC. |
| `end_range_soc` | same RPC | The SOC that prediction belonged to — the km-per-% anchor. |
| `end_voltflow_est_km` | `captureSessionEndVoltflowEstimate()` (TS, after the RPC) | Voltflow's `estimateRangeFromSoc()` at the same anchor SOC, read like the live display does (latest deduped drive, per-car capacity and reserve). |

All three are **historical prediction artifacts**. The car's `range_est_km` must never enter
the live user-visible estimate: the dependency-graph ban in
`src/lib/voltflowmate/range-estimate.test.mjs` stays in force, and these columns are only
ever read forward, at grading time. The single approved display consumer is the "Car Promise"
chip on the vehicle live page (phase 4b below) — it shows the promise multiplied by the trust
factor and never writes anything back into an estimator input. A capture failure never blocks
session close; sessions closed before the migration keep nulls (a bounded backfill fills rows
whose samples are still inside retention).

### Range trust factor (phase 4a)

`src/lib/voltflowmate/range-trust-factor.ts` turns graded cycles into a forward correction:
`factor = recency-weighted median(actualKmAt100 / predictedKmAt100)` over cycles ending in a
trailing 90-day window, where each cycle's weight halves every 14 days (so a change in how the
car forms its promise washes out in weeks, not a quarter), requiring ≥3 samples, clamped to
[0.5, 1.15], and `null` below that. It is served as
`trust` inside the `?type=range-prediction` report (computed over the trailing window even
when the display window is narrower) and shown as a "Trust factor … a promise usually means
≈X km" line on the Range forecast accuracy card. It never feeds `range-estimate.ts` — the ban
above still applies.

### Corrected car promise on the live page (phase 4b)

Approved 2026-10-06 as the deliberate ban-exemption decision. `correctCarPromise(rangeEstKm,
trust)` (in `range-trust-factor.ts`) scales the car's *current* live promise and the vehicle
live page shows it as a "Car Promise" hero chip, fetched through the slim
`?type=range-trust` API branch via `useRangeTrustQuery` (1 h staleTime — the factor moves on
a days scale). Rules of the exemption:

- **Display-only.** The corrected number is rendered as-is and never enters
  `range-estimate.ts`, the Telegram widget, or push notifications — the 4 banned modules stay
  banned; the exemption lives in `vehicle-live-view.tsx` only, recorded in
  `range-estimate.test.mjs`.
- **All-or-nothing.** `correctCarPromise` returns `null` unless both a plausible promise
  (0–1000 km) and a learned factor exist; the chip is hidden rather than showing the raw car
  number under a "corrected" label.
- **Clearly labelled.** It is a separate chip ("Car Promise"), never merged into the
  AI/Math Range values.

## Battery Consistency diagnostics

`bydmate_capture_session_end_delta()` runs at every session-close path (manual stop, atomic
auto-close, reconciliation) and writes three columns describing the top-of-charge cell-voltage
spread — the difference between the pack's highest and lowest reported cell voltage, near the
session's peak SOC:

| Column | Meaning |
| --- | --- |
| `end_max_cell_delta_v` | A single raw sample's delta — noise-sensitive; kept for the existing per-session "Delta by SOC" chart. |
| `end_delta_soc` | The SOC at which the above was measured. |
| `end_median_cell_delta_v` | The median delta across the same top-of-charge window (migration `20260914120000`) — a noise-robust companion used for cross-session trending. Null on sessions closed before this migration shipped; there is no backfill. |

`src/lib/voltflowmate/battery-consistency.ts` is the canonical calculation layer built on
`end_median_cell_delta_v`: it classifies a provisional status (`excellent`/`good`/`watch`/`poor`,
thresholds centralized and explicitly marked provisional, not derived from a battery-engineering
standard) and a trend (`improving`/`stable`/`worsening`), comparing the latest top-of-charge
reading against the median of prior comparable readings so one noisy session can't flip the
label. Only the top-of-charge context ships today; mid-SOC-rest and under-load contexts are
deferred (see BACKLOG.md).

**Hard constraints, verified on-car (2026-09-14) and enforced by this module, not just by
convention:**

- **No per-cell diagnosis.** Di+ reports only the pack's minimum and maximum cell voltage, never
  a per-cell array, a physical cell number for Vmin/Vmax, or per-cell internal resistance. Nothing
  in the product may claim to identify a specific weak cell, invent a cell number, or call this
  spread "internal resistance" — it is cell voltage spread / pack consistency only.
- **SOH has no more-authoritative source.** There is no `FID_SOH` or any autoservice/FID SOH
  field anywhere in the ingest pipeline — the only SOH is `telemetry.soh_percent`, the Mate
  Android app's own on-device estimate. It must always be labeled as an app-side estimate, never
  "vehicle-reported."
- **Battery temperature spread is not computable today.** Only a single rolling average
  (`telemetry.battery_temp_c`) exists; no simultaneous pack Tmin/Tmax field is ingested. The
  module returns an explicit "unavailable" result rather than fabricating a spread — this is a
  telemetry gap, not a bug, and must not be silently dropped or defaulted to zero.

## Verification

The focused tests cover charging-signal interpretation, automatic start/stop logic, and
session reconciliation:

```bash
npm run test
# Optional focused run while working on auto-session logic:
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test src/features/charging/_server/auto-session.test.mjs
```

`npm run test` recursively includes every charging suite, including
`src/features/charging/_server/auto-session.test.mjs`. The focused command is an alternative
for a narrow check, not an additional requirement after the full suite.
