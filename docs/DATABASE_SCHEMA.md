# Database Schema

All tables live in the `public` schema on Supabase/Postgres.
RLS is enabled on every table; all user-scoped rows use `user_id = auth.uid()`.

---

## Entity-Relationship Overview

```
auth.users (Supabase Auth)
  │
  ├─── profiles            (1:1)
  │       │
  │       ├─── push_subscriptions      (1:N)
  │       ├─── dashboard_layouts       (1:1)
  │       └─── bydmate_devices         (1:N per user+kind)
  │
  ├─── cars                (1:N)
  │       │
  │       ├─── charging_sessions          (1:N)
  │       ├─── vehicle_service_records    (1:N)
  │       └─── vehicle_service_reminders  (1:N)
  │
  ├─── charging_tariff_locations  (1:N, per user)
  ├─── user_providers             (1:N, per user)
  ├─── user_tariff_time_windows   (1:N, per user; optional FK → user_providers)
  │
  ├─── bydmate_live_snapshots     (1:1 per user+vehicle_id)
  ├─── bydmate_telemetry_samples  (1:N per user+vehicle_id)
  ├─── bydmate_telemetry_hourly   (1:N per user+vehicle_id, hourly rollup)
  ├─── bydmate_live_status_state  (1:1 per user+vehicle_id, app notification state)
  ├─── bydmate_telemetry_points   (1:N, DEPRECATED v1)
  ├─── bydmate_battery_snapshots  (1:N per user+vehicle_id)
  ├─── bydmate_idle_drains        (1:N per user+vehicle_id)
  ├─── telegram_live_messages     (1:1 per user+vehicle_id)
  ├─── bydmate_vehicle_identity   (1:N per user+vehicle_uid)
  ├─── bydmate_vehicle_identity_events (1:N per user+vehicle_uid)
  ├─── bydmate_webhook_tokens     (1:N per user+vehicle_id)
  ├─── aux_voltage_daily_rollups  (1:N per user+vehicle_id+date)
  ├─── soh_daily_rollups          (1:N per user+vehicle_id+date)
  ├─── phantom_drain_daily_rollups(1:N per user+vehicle_id+date)
  │
  ├─── bydmate_trips              (1:N per user+vehicle_id)
  │       └─── bydmate_trip_track_points  (1:N per trip)
  │
  ├─── vehicle_commands           (1:N per user+vehicle_id)
  ├─── vehicle_command_schedules  (1:N per user+vehicle_id)
  ├─── user_service_categories    (1:N)
  │
  └─── (admin) admin_users
          ├─── admin_audit_log              (1:N)
          └─── admin_activity_daily_rollups (1:N per user+date)

mate_app_releases               (global, no user_id)
knowledge_categories            (global CMS)
knowledge_articles              (global CMS)
knowledge_article_views         (global, view counters)
faq_items                       (global CMS)
accessories                     (global CMS)
spare_parts                     (global CMS)
article_relations               (global CMS)
knowledge_items                 (global, vector search)
service_providers               (global, public catalog)

telegram_group_events           (service-role only, Telegram inbox)
community_listings              (moderated drafts from telegram_group_events)
```

---

## Tables

### `profiles`
Mirror of `auth.users`. Created automatically on signup via trigger.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | = `auth.users.id` |
| `email` | text | |
| `preferred_currency` | text | `EUR/USD/BYN/RUB`, default `EUR` |
| `preferred_locale` | text | `en/be/ru`, default `en` |
| `default_price_per_kwh` | numeric | Legacy single tariff, default 0.12 |
| `home_price_per_kwh` | numeric | Tiered tariff — home charger |
| `commercial_ac_price_per_kwh` | numeric | Tiered tariff — AC public |
| `fast_dc_price_per_kwh` | numeric | Tiered tariff — DC fast |
| `timezone` | text | IANA timezone used for tariff time windows (detected from the browser when windows are saved; fallback `Europe/Minsk`) |
| `bydmate_cloud_api_key` | text unique | API key for telemetry ingest |
| `vehicle_connected_at` | timestamptz | First accepted telemetry time; used to mark Mate onboarding complete |
| `telegram_id` | bigint | Telegram user ID (nullable) |
| `telegram_username` | text | Telegram username |
| `notify_channel` | text | `web_push`, `telegram`, or `both`, default `web_push` |
| `live_status_mode` | text | User-owned Android live-status preference: `off`, `charging`, or `charging_parked`; default `charging` |
| `live_fast_until` | timestamptz | App-owned, expiring visible-view status grant; safe to lose |
| `live_fast_vehicle_id` | text | Vehicle alias the expiring fast-status grant applies to |
| `is_premium` | boolean | Manual premium override (`20260615140000`) |
| `premium_until` | timestamptz | Time-limited premium expiry (`20260617133000`) |
| `last_active_at` | timestamptz | Last telemetry or login (`20260706120000`) |
| `inactivity_warning_sent_at` | timestamptz | Set when the 30-day inactivity warning email is sent; account is eligible for deletion once `last_active_at` is >60 days old **and** this is set |
| `analytics_card_order` | jsonb | User-owned Analytics-tab card order (string ids); NULL = default order (`20261006210000`) |
| `pressure_unit` | text | Tire pressure unit: `kpa`, `bar`, or `psi`, default `kpa` (`20260815214000`) |
| `created_at` | timestamptz | |

Effective premium = `is_admin OR is_premium OR premium_until > now()`, computed by
`public.is_user_premium(user_id)`. See [PREMIUM_ADMIN.md](PREMIUM_ADMIN.md).
Donations do not set either profile field.

---

### `cars`
User's registered vehicles.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → auth.users | |
| `name` | text | Display name |
| `vehicle_alias` | text | Telemetry stream vehicle identifier linking to `bydmate_live_snapshots.vehicle_id` |
| `battery_capacity_kwh` | numeric | Usable pack capacity (kWh) |
| `default_charger_power_kw` | numeric | Default 4.4 |
| `default_efficiency_percent` | numeric | AC (home/commercial) grid-to-battery efficiency, default 90, 0–100 |
| `fast_dc_efficiency_percent` | numeric | Fast-DC grid-to-battery efficiency, measured separately (`20260713100000`) — DC dispensers meter upstream of cooling/heat losses AC doesn't have |
| `aux_battery_chemistry` | text | 12 V battery chemistry: `pb` (lead-acid) or `lfp` (lithium iron phosphate), default `pb` (`20260826190000`) |
| `range_reserve_soc` | numeric | Usable reserve SOC percentage, default 10 (`20261006120000`) |
| `model_generation` | text | `gen1_2024` or `gen2_2025` |
| `created_at` | timestamptz | |

---

### `charging_sessions`
One row per charge event, live-updated during charging.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `car_id` | uuid FK → cars | |
| `start_percent` | numeric | SOC at session start, 0–100 |
| `current_percent` | numeric | Latest SOC, live-updated |
| `target_percent` | numeric | User's charge target, 0–100 |
| `battery_capacity_kwh` | numeric | Snapshot at session creation |
| `charger_power_kw` | numeric | |
| `efficiency_percent` | numeric | |
| `price_per_kwh` | numeric | Base price at start; weighted average after a scheduled close |
| `tariff_schedule` | jsonb | Immutable snapshot `{timezone, basePricePerKwh, windows[]}` used for time-of-day splitting; null = flat price (`20261223120000`) |
| `charged_energy_kwh` | numeric | Accumulated energy |
| `estimated_cost` | numeric | |
| `status` | text | `idle / charging / completed / stopped` |
| `tariff_type` | text | `home / commercial_ac / fast_dc` |
| `provider_type` | text | `home / malanka / evika / forevo / zaryadka / batterfly / custom / user_provider` — `user_provider` means look up `user_provider_id` |
| `user_provider_id` | uuid FK → user_providers | Set only when `provider_type = 'user_provider'` (`20260706180000`) |
| `tariff_manual` | boolean | User manually overrode tariff |
| `tariff_selected_at` | timestamptz | When the user last manually picked a tariff/provider on this session; delays auto-saving a GPS tariff location until the pick "sticks" (`20260706020000`) |
| `energy_overridden` | boolean | True when energy/cost were set from a non-SOC source |
| `energy_corrected_at` | timestamptz | When a provider-billed energy/cost correction was applied |
| `manual_entry` | boolean | True only for a receipt-based, user-entered missed charge |
| `session_origin` | text | `legacy / manual_receipt / telemetry_recovered`; provenance for history display |
| `recovery_key` | text | Nullable idempotency key (`startedAt:stoppedAt` of the recovered window) for telemetry recovery, owner-confirmed or automatic after a late delivery; unique per user/car when present |
| `end_max_cell_delta_v` | numeric | Maximum cell-voltage delta measured near the session's peak charging SOC (single sample, noise-sensitive) |
| `end_delta_soc` | numeric | SOC at which `end_max_cell_delta_v` was measured |
| `end_median_cell_delta_v` | numeric | Median cell-voltage delta over the same top-of-charge window (`20260914120000`) — noise-robust companion to `end_max_cell_delta_v`, the value Battery Consistency trends against. Null until a session closes under this definition; no backfill for older sessions |
| `end_range_est_km` | numeric | Car-reported range (km) on the last charging sample of the session (`20261006180000`) — a historical prediction artifact for range-accuracy grading; never feeds the live user-visible estimate (`range-estimate.test.mjs` ban intact) |
| `end_range_soc` | numeric | SOC at which `end_range_est_km` was reported; the km-per-% anchor shared by both predictions |
| `end_voltflow_est_km` | numeric | Voltflow model estimate (km) at the same anchor SOC, captured at close by `src/lib/voltflowmate/range-prediction-capture.ts` (the estimator lives in TS and is not re-implemented in SQL) |
| `started_at` | timestamptz | |
| `stopped_at` | timestamptz | |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | Auto-updated via trigger |

Constraint: `start_percent < target_percent`.
Realtime replication enabled.

### `charging_efficiency_observations`
App-owned measurements created when a user corrects a completed session with provider-billed
energy and cost. They preserve the evidence required to suggest, but never automatically apply,
per-car charging efficiency values after raw telemetry retention expires.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` / `car_id` / `session_id` | uuid FK | Owning account, car, and corrected session |
| `tariff_type` | text | `home`, `commercial_ac`, or `fast_dc` |
| `measured_efficiency_percent` | numeric | Battery-side SOC energy divided by provider-billed grid energy |
| `soc_delta_percent` / `battery_capacity_kwh` | numeric | Inputs used for the measurement |
| `billed_energy_kwh` / `billed_total_cost` | numeric | User-entered provider-billed values |
| `avg_battery_temp_c` / `avg_outside_temp_c` / `avg_charge_power_kw` | numeric | Telemetry context snapshot; nullable |
| `telemetry_sample_count` | integer | Samples contributing to that context |
| `computed_at` | timestamptz | Correction time |

---

### `charging_tariff_locations`
Named GPS-tagged locations for automatic tariff detection.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `name` | text | e.g. "Home", "Work" |
| `lat` | double precision | |
| `lng` | double precision | |
| `radius_m` | numeric | Default 150, max 5000 |
| `tariff_type` | enum | `home / commercial_ac / fast_dc` |
| `provider_type` | enum | `home / malanka / evika / forevo / zaryadka / batterfly / custom / user_provider` |
| `user_provider_id` | uuid FK → user_providers | Set only when `provider_type = 'user_provider'` |
| `price_per_kwh_override` | numeric | Overrides profile tariff if set |
| `created_at` | timestamptz | |

---

### `user_providers`
User-owned charging providers — labels and per-tariff prices the user can edit or
delete. Migration `20260706180000` created the table; `20260706200000` folded the
previously hardcoded built-in providers (Home, Malanka, Evika!, forEVo, Zaryadka,
BatteryFly) into it as ordinary seeded rows every user can reprice or delete, except
Home (`is_default = true`, permanent). The old app-owned `provider_tariffs` override
table was dropped in the same migration — this is the sole editable provider store now.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `label` | text | Display name, e.g. "Home", "Malanka" |
| `home_price_per_kwh` | numeric | |
| `commercial_ac_price_per_kwh` | numeric | |
| `fast_dc_price_per_kwh` | numeric | |
| `is_default` | boolean | True only for the permanent seeded "Home" row |
| `created_at` / `updated_at` | timestamptz | |

Unique on `(user_id, label)`. Seed prices must match `PROVIDER_TARIFF_PRESETS` in
`src/lib/charging-tariffs.ts`.

---

### `user_tariff_time_windows`
User-owned dual-tariff (time-of-day) price windows (`20261223120000`). RLS scoped to
`auth.uid() = user_id`.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → auth.users | Owner |
| `user_provider_id` | uuid FK → user_providers | Nullable; null = profile custom/default prices. Cascade on provider delete |
| `tariff_type` | `charging_tariff_type` | `home / commercial_ac / fast_dc` |
| `label` | text | Optional label, e.g. "Night" |
| `start_minute` / `end_minute` | smallint | Local minutes 0–1439; `start > end` wraps past midnight; start ≠ end |
| `price_per_kwh` | numeric | ≥ 0 |
| `created_at` / `updated_at` | timestamptz | `updated_at` via trigger |

Windows for one owner + tariff type must not overlap; uncovered minutes use the source's
base price. Indexed on `(user_id, user_provider_id, tariff_type)`.

---

### `push_subscriptions`
Web Push API subscriptions (one per device/browser).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `endpoint` | text unique | Push endpoint URL |
| `p256dh` | text | Public key |
| `auth` | text | Auth secret |
| `expiration_time` | bigint | Nullable |
| `created_at` / `updated_at` | timestamptz | |

---

### `bydmate_devices`
Paired on-car client devices (VoltFlow Mate APK and VoltFlow Dashboard head unit), holding distinct API keys per kind (`20260816120000`, `20260817090000`).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → auth.users | |
| `device_kind` | text | `mate` (car gateway) or `dashboard` (head-unit cluster app) |
| `api_key` | text unique | Paired client key |
| `api_key_hash` | text unique | Server-side HMAC hash for fast authenticated lookup |
| `app_version` | text | Display version string reported on pairing or session (e.g. `0.6.1`) |
| `version_code` | integer | Android version code reported on pairing or session (e.g. `344`) |
| `created_at` / `updated_at` | timestamptz | |

Unique on `(user_id, device_kind)`. Pairing one device kind never evicts another.

---

### `dashboard_layouts`
Cloud backups of VoltFlow Dashboard cluster widget layouts (`20260816140000`).

| Column | Type | Notes |
|---|---|---|
| `user_id` | uuid PK/FK → auth.users | One layout backup per account |
| `layout` | jsonb | Verbatim client widget layout configuration (max 256 KB) |
| `layout_version` | integer | Config schema version for compatibility checks |
| `updated_at` | timestamptz | Last backup timestamp |

---

## Telemetry

### `bydmate_live_snapshots`
Latest telemetry snapshot per vehicle — **one row per user+vehicle_id** (upserted on every ingest).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `vehicle_id` | text | Matches `cars.vehicle_alias` |
| `user_id` | uuid FK | |
| `source` | text | `BYDMate` |
| `schema_version` | integer | |
| `device_time` | timestamptz | Timestamp from vehicle |
| `received_at` | timestamptz | Server ingest time |
| `telemetry` | jsonb | Parsed fields (soc, speed, power, …) |
| `location` | jsonb | `{lat, lon, accuracy_m, …}` |
| `raw_payload` | jsonb | Original validated payload (size-reduced 2026-06); GPS is removed with `location` after 24 h of inactivity |
| `mate_version` | text | Client version reported by telemetry (`20260613120000`) |
| `updated_at` | timestamptz | |

Unique constraint: `(user_id, vehicle_id)`.

### `bydmate_live_status_state`
App-owned per-vehicle state used by the server to throttle and deduplicate Android live-status
web pushes. It is distinct from `profiles.live_status_mode`, which is the user's preference.

| Column | Type | Notes |
|---|---|---|
| `user_id` / `vehicle_id` | uuid / text PK | Account and vehicle stream |
| `last_state` | text | Most recently processed `charging`, `parked`, or `driving` phase |
| `last_sent_at` | timestamptz | Last live-status push action |
| `last_soc` | numeric | SOC associated with the last action |
| `charge_started_at` / `charge_start_soc` | timestamptz / numeric | State for the charging delta and ETA |
| `updated_at` | timestamptz | Trigger-maintained |

---

### `bydmate_telemetry_samples`
~1 Hz lean telemetry samples (v2). Primary time-series table.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `vehicle_id` | text | |
| `user_id` | uuid FK | |
| `device_time` | timestamptz | |
| `received_at` | timestamptz | |
| `telemetry` | jsonb | `{soc, speed_kmh, power_kw, charge_power_kw, battery_temp_c, cabin_temp_c, outside_temp_c, soh_percent, odometer_km, gear, …}` |

Unique on `(user_id, vehicle_id, device_time)`.

Day-range charts use `bydmate_telemetry_day_buckets(user, vehicle, from, to, 800)`
rather than a leading raw-row limit. Fixed time buckets cover the complete requested
window and emit min/max/last envelopes (at most 2,400 points). Min/max retain sharp
power, speed, temperature, SOC, auxiliary-voltage, and cell-voltage transients; last
retains an actual end-of-bucket sample and state context. Every row carries full-source
count/first/last metadata, and the server pages the RPC response then rejects incomplete
coverage instead of returning a plausible partial chart.

Auxiliary-battery analytics use `bydmate_aux_voltage_daily(user, vehicle, from, to)` to
return UTC-day min/max voltage, the median resting voltage after two continuous parked,
unplugged hours, and its sample count. `bydmate_is_parked_unplugged(telemetry, gun_state)`
is the immutable per-sample predicate shared with `bydmate_phantom_drain_daily`; callers
retain their distinct two-hour and four-hour interval thresholds. Inputs resolve
`telemetry.aux_voltage_v` before `diplus_voltage_12v` and are revalidated to 6–18 V.
Retention: free users **30 days**; Premium/Admin data is retained indefinitely while the account
is active (migration `20260626130000`). Managed by `purge_old_bydmate_telemetry_by_tier()` (see
[Retention & Housekeeping](#retention--housekeeping)).

---

### `bydmate_telemetry_hourly`
Hourly rollup aggregates derived from samples.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `vehicle_id` | text | |
| `hour_start` | timestamptz | Truncated to the hour |
| `sample_count` | integer | |
| `soc_min/max/last` | numeric | |
| `speed_max` | numeric | |
| `power_avg` | numeric | |
| `battery_temp_avg` | numeric | |
| `cabin_temp_avg` | numeric | |
| `outside_temp_avg` | numeric | |

Unique on `(user_id, vehicle_id, hour_start)`.

---

### `bydmate_telemetry_points`
**DEPRECATED** — v1 telemetry with full raw payloads. No longer written. Kept for historical reads.

---

### `bydmate_battery_snapshots`
BMS health snapshots recorded at charge session ends where SOC delta ≥5%. Tracks
battery degradation over time (`20260708140000`).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `vehicle_id` | text | |
| `recorded_at` | timestamptz | |
| `odometer_km` | numeric | |
| `soc_start` / `soc_end` | numeric | |
| `kwh_charged` | numeric | |
| `calculated_capacity_kwh` | numeric | |
| `soh_percent` | numeric | |
| `cell_delta_v` | numeric | |
| `bat_temp_avg_c` | numeric | |
| `charge_id` | uuid | |
| `created_at` | timestamptz | |

### `bydmate_idle_drains`
Zero-km trips from BYD `energydata` indicating parked energy consumption
(`20260708140000`).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `vehicle_id` | text | |
| `start_ts` / `end_ts` | timestamptz | |
| `kwh_consumed` | numeric | |
| `created_at` | timestamptz | |

### `telegram_live_messages`
Tracks the single editable Telegram live-status message per vehicle. Replaced the
discrete connect/park/disconnect notifications (`bydmate_vehicle_state_notifications`,
dropped `20260706000000`) — see
[VEHICLE_STATE_NOTIFICATIONS.md](VEHICLE_STATE_NOTIFICATIONS.md).

| Column | Type | Notes |
|---|---|---|
| `user_id` | uuid PK part | |
| `vehicle_id` | text PK part | |
| `chat_id` | bigint | |
| `message_id` | integer | |
| `status` | text | `active` (only value currently written) |
| `last_state` | text | Last state rendered in widget (`charging/parked/driving/offline`), bypasses edit throttle on change (`20261012120000`) |
| `rendered_device_time` | timestamptz | Device time of the sample on screen; an older batch is skipped so a flushed offline queue never walks the widget backwards; null = unknown (`20261021120000`) |
| `updated_at` | timestamptz | |

### `bydmate_diagnostic_uploads`
Audit of Mate «Отправить диагностику» uploads relayed to the developer's Telegram chat
(`20261021130000`). The bundle is **not** stored — only this row, which drives the rate limit
(3 / vehicle / hour, 10 / user / day) in `POST /api/bydmate/diagnostics`. App-owned; RLS on with
no policies, service_role only.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid → `auth.users` | cascade delete |
| `vehicle_id` | text | resolved vehicle alias |
| `created_at` | timestamptz | |
| `size_bytes` | integer | gzip size after server redaction |
| `mate_version` | text | from `X-Mate-Version`, nullable |
| `status` | text | `sent` / `failed` |
| `telegram_message_id` | bigint | when sent |
| `error` | text | Telegram error, ≤ 200 chars |

### `bydmate_vehicle_identity`
Maps on-car APK hardware install identity (`X-Vehicle-Uid`) to the vehicle alias (`20260924120000`). Survives renaming of the car in the APK or web UI.

| Column | Type | Notes |
|---|---|---|
| `user_id` | uuid PK part → auth.users | |
| `vehicle_uid` | text PK part | Hardware client UUID created on APK install |
| `vehicle_id` | text | The canonical vehicle alias this UID is bound to |
| `mate_name` | text | Latest display name sent by the APK |
| `created_at` / `updated_at` | timestamptz | |

Companion `bydmate_vehicle_identity_events` records an audit trail of identity lifecycle events (`bound`, `renamed`, `merged`).

---

### `bydmate_webhook_tokens`
Tokens for third-party BYDMate Webhook telemetry integration without API key headers (`20260929130000`).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → auth.users | |
| `vehicle_id` | text | Bound vehicle alias |
| `token_hash` | text unique | SHA-256 HMAC hash of the webhook URL token |
| `label` | text | User-facing description |
| `created_at` | timestamptz | |

---

### `aux_voltage_daily_rollups`
Precomputed UTC-day aggregates for 12 V auxiliary battery resting voltage and health trends (`20260827144925`).

| Column | Type | Notes |
|---|---|---|
| `user_id` / `vehicle_id` / `date` | uuid / text / date PK | Account, vehicle, and UTC calendar date |
| `v_resting` | numeric | Median resting voltage after 2+ hours parked and unplugged |
| `resting_sample_count` | integer | Samples contributing to `v_resting` |
| `v_min` / `v_max` | numeric | Daily voltage extrema |
| `sample_count` | integer | Total telemetry samples on that date |
| `last_device_time` | timestamptz | Last sample device timestamp |
| `updated_at` | timestamptz | |

---

### `soh_daily_rollups`
Precomputed UTC-day snapshots of battery State of Health (SoH) degradation trends (`20260903120000`).

| Column | Type | Notes |
|---|---|---|
| `user_id` / `vehicle_id` / `date` | uuid / text / date PK | Account, vehicle, and UTC calendar date |
| `soh_percent` | numeric | Authoritative battery SoH percentage (from BMS `FID_SOH`) |
| `sample_count` | integer | Total telemetry samples on that date |
| `last_device_time` | timestamptz | |
| `updated_at` | timestamptz | |

---

### `phantom_drain_daily_rollups`
Precomputed UTC-day parked phantom drain aggregates (`20260908120000`).

| Column | Type | Notes |
|---|---|---|
| `user_id` / `vehicle_id` / `date` | uuid / text / date PK | Account, vehicle, and UTC calendar date |
| `soc_start` / `soc_end` | numeric | SOC at the start and end of parked idle intervals |
| `drain_percent` | numeric | Net parked SOC drop |
| `idle_hours` | numeric | Total qualifying parked unplugged hours |
| `sample_count` | integer | Samples contributing to intervals |
| `last_device_time` | timestamptz | |
| `updated_at` | timestamptz | |

---

## Trips

### `bydmate_trips`
One row per drive trip. Legacy/daemon trips are server-derived; modern `client_trip` rows carry
the Mate APK's cumulative aggregate.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `vehicle_id` | text | |
| `started_at` | timestamptz | |
| `ended_at` | timestamptz | Null if still open |
| `last_device_time` | timestamptz | Last sample seen |
| `sample_count` | integer | |
| `client_trip` | boolean | True when the APK owns the cumulative aggregate and final block |
| `track_point_count` | integer | |
| `distance_km` | numeric | **Delta** from `trip_meter_baseline_km`, not raw odometer |
| `trip_meter_baseline_km` | numeric | Odometer reading at trip start |
| `soc_start / soc_end` | numeric | |
| `max_speed_kmh` | numeric | |
| `avg_speed_kmh` | numeric | |
| `avg_consumption_kwh_100km` | numeric | |
| `track_simplified_at` | timestamptz | Set after Ramer-Douglas-Peucker simplification |
| `regen_energy_kwh` | numeric | Cumulative recovered energy in kWh (`20260530121000`) |
| `traction_energy_kwh` | numeric | Cumulative traction energy in kWh (`20260530121000`) |
| `source` | text | `telemetry` (default, from `bydmate_telemetry_samples`) or `byd_energydata` (imported from the car's own trip log, no ADB required, no SOC/track data) — `20260706190000` |
| `fuel_kwh` | numeric | PHEV (DM-i) fuel consumption from BYD `energydata`. **Unit is ambiguous** — column is named `_kwh` but the migration comment says "liters equivalent"; NULL for pure EVs, >0 for PHEV (`20260708120000`) |

---

### `bydmate_trip_finalization_audits`
User-owned operational evidence that a modern client-owned trip's final block was accepted.
No GPS or raw telemetry is stored. The owner can read the row through RLS; clients cannot write
it. Retained for 30 days for every entitlement tier.

| Column | Type | Notes |
|---|---|---|
| `trip_id` | uuid PK/FK → bydmate_trips | One first-accepted final block per trip; cascade delete |
| `user_id` | uuid FK | RLS owner |
| `vehicle_id` | text | Vehicle scope |
| `ended_at` | timestamptz | Client-reported trip end |
| `accepted_at` | timestamptz | First server acceptance |
| `delivery_delay_seconds` | integer | `accepted_at − ended_at`; may be negative if the device clock is ahead |

---

### `bydmate_trip_track_points`
Raw GPS track points (simplified in-place by `bydmate_simplify_trip_track()`).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `trip_id` | uuid FK → bydmate_trips | cascade delete |
| `user_id` | uuid FK | |
| `device_time` | timestamptz | |
| `lat / lon` | double precision | |
| `accuracy_m` | numeric | |
| `bearing_deg` | numeric | |
| `speed_kmh` | numeric | |
| `power_kw` | numeric | |
| `soc` | numeric | |

---

## Vehicle Commands

### `vehicle_commands`
Remote commands dispatched from the PWA to the vehicle via Mate.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `vehicle_id` | text | |
| `type` | text | Command type |
| `params` | jsonb | Command parameters |
| `status` | enum | `pending / sent / done / failed / rejected` |
| `result` | jsonb | Response from vehicle |
| `created_at` | timestamptz | |
| `executed_at` | timestamptz | |

### `vehicle_command_schedules`
Recurring remote commands. Each row stores the user’s local `run_time`, IANA
`time_zone`, selected Sunday–Saturday `days_of_week`, and calculated `next_run_at`.
The Mate command-poll route atomically creates a normal `vehicle_commands` row only for
runs that are at most two minutes late, then advances `next_run_at`; missed runs are
skipped deliberately.

---

## Service Records

### `vehicle_service_records`
Maintenance and repair records for a car.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `car_id` | uuid FK → cars | |
| `title` | text | |
| `category` | text | |
| `service_type` | text | `maintenance / repair / inspection / …` |
| `performed_date` | date | |
| `odometer_km` | numeric | |
| `vendor_name / vendor_location` | text | |
| `parts_cost / labor_cost / total_cost` | numeric | |
| `currency` | text | Default `EUR` |
| `notes` | text | |
| `receipt_url / photo_urls` | text / jsonb | |
| `next_due_date` | date | |
| `next_due_km` | numeric | |
| `created_at` | timestamptz | |

---

### `vehicle_service_reminders`
Recurring or date/km-based service reminders.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `car_id` | uuid FK → cars | |
| `title` | text | |
| `category` | text | |
| `due_date` | date | |
| `due_km` | numeric | |
| `interval_days` | integer | For recurring reminders |
| `interval_km` | numeric | |
| `auto_renew` | boolean | |
| `last_completed_at` | timestamptz | |
| `created_at` | timestamptz | |

---

### `user_service_categories`
Custom service categories per user.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK | |
| `name` | text | |
| `color` | text | Hex colour, default `#6B7280` |
| `created_at` | timestamptz | |

Unique on `(user_id, name)`.

---

## App Releases

### `mate_app_releases`
BYDMate Android APK release history (global, no user scope).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `version` | text unique | e.g. `"0.3.9.4"` |
| `version_code` | integer | e.g. `323` |
| `apk_url` | text | Direct download link |
| `release_notes` | text | Changelog |
| `published_at / created_at` | timestamptz | |

---

## Knowledge / CMS

Global content tables (no `user_id`). Managed by admins. Public read-only.

### `knowledge_categories`
| `id` uuid PK | `slug` unique | `title` | `description` | `sort_order` |

### `knowledge_articles`
Full articles with blocks.
| `id` uuid PK | `slug` unique | `title` | `summary` | `category_id` FK | `content` jsonb (blocks) | `tips` jsonb | `warnings` jsonb | `tags` text[] | `status` (draft/published) | `model_generations` text[] | `images` jsonb | `published_at` |

### `faq_items`
| `id` uuid PK | `question` | `answer` | `category_id` FK | `tags` text[] | `status` | `sort_order` |

### `accessories`
| `id` uuid PK | `title` | `category_id` FK | `use_case` | `why_useful` | `what_to_check` jsonb | `priority` | `risk_notes` jsonb | `external_links` jsonb | `image_url` | `model_generations` text[] | `status` | `sort_order` |

### `spare_parts`
| `id` uuid PK | `title` | `description` | `category_id` FK | `part_number` | `compatibility` | `external_links` jsonb | `images` jsonb | `model_generations` text[] | `status` | `sort_order` |

### `article_relations`
M2M self-join on `knowledge_articles`.
| `article_id` uuid | `related_article_id` uuid |

### `knowledge_article_views`
Article view counters, kept in their own table rather than a column on
`knowledge_articles` (`20260713190000`) — that table's `BEFORE UPDATE` trigger stamps
`updated_at = now()`, so a `view_count` column there would turn "recently updated" into
"recently viewed". `anon`/`authenticated` have select-only grants; the only write path
is the `SECURITY DEFINER` RPC `increment_knowledge_article_view(slug)`.

| `article_id` uuid PK → knowledge_articles | `view_count` bigint | `last_viewed_at` timestamptz |

### `knowledge_items`
Flattened published knowledge records for content discovery.
| `id` uuid PK | `title` | `content` | `category` | `source_type` | `source_url` | `telegram_message_id` | `source_id` uuid | `source_slug` | `model_generations` text[] | `tags` text[] | `is_published` boolean |

### `service_providers`
App-owned public directory of repair shops, mobile services, detailers, and purchasable
service offers. Published rows are readable anonymously; admin users manage the catalog.
Booking and payment remain external links.

| Column | Purpose |
|---|---|
| `name` | Provider or service name |
| `provider_type` | Service center, mobile service, detailer, parts and service, or other |
| `city`, `address`, `service_area` | Location, street address, and coverage |
| `services` jsonb | Services offered, one string per item |
| `price_from`, `currency` | Optional starting price |
| `external_links` jsonb | Contact, booking, website, or payment links |
| `model_generations` text[] | Compatible Yuan Up generations |
| `verified_at` | Optional date of last catalog verification |
| `status` | `draft`, `published`, or `archived` |

---

## Community marketplace (Telegram bot)

Raw Telegram group messages become moderated marketplace drafts, never public content
directly. The live pipeline runs outside the Next.js app, in the Python edge server
`scripts/telegram-miniapp-server.py`: `handle_webhook()` receives the real registered
Telegram webhook, `process_telegram_group_event()` writes the raw event, classifies it
with `verify_telegram_text()`, and `upsert_community_listing()` inserts the
`community_listings` draft — all inline on the same request, with
`process_pending_group_events()` as a batch retry path. A TypeScript equivalent
(`verifyTelegramContext` in `src/lib/llm-context-verifier.ts`) exists but is not wired
to any ingest path; `src/app/api/telegram/webhook/route.ts` only sends the PWA deep-link
reply and never touches `telegram_group_events` or `community_listings`. The Next.js app
reads `community_listings` only through the admin moderation UI
(`src/lib/supabase/community-listings.ts`, `src/app/admin/knowledge/marketplace/`).

### `telegram_group_events`
Short-lived, service-role-only inbox for Telegram group updates (`20260714150000`,
verification columns added `20260714153000`). `anon`/`authenticated` have no grants at
all — service role only. Rows expire after 7 days (`expires_at`).

| Column | Purpose |
|---|---|
| `update_id`, `chat_id`, `message_id` | Telegram identifiers |
| `event_type` | `new` or `edited` |
| `text`, `raw_update` jsonb | Message content |
| `status` | `pending / processing / processed / failed / ignored` |
| `intent` | Qwen classification: `sell / wanted / service / question / irrelevant / ambiguous` |
| `confidence` | 0–1 |
| `title`, `item_type`, `city`, `generation`, `price`, `currency`, `contact` | Extracted listing fields |
| `actionable` | Whether this event should become a `community_listings` draft |
| `needs_review` | Default `true` — admin must confirm before publish |
| `expires_at` | Default `received_at + 7 days` |

### `community_listings`
Moderated marketplace drafts derived from `telegram_group_events` (`20260714160000`,
admin write grants `20260715100000`). Drafts are never public until an admin
explicitly publishes them (`status = 'published'`). Managed via
`src/lib/supabase/community-listings.ts` and `src/app/admin/knowledge/marketplace/`.

| Column | Purpose |
|---|---|
| `owner_user_id` | Nullable — set if the poster is a linked VoltFlow user |
| `telegram_user_id` | Poster's Telegram ID |
| `listing_type` | `sell / wanted / service` |
| `title`, `description`, `item_type`, `city`, `generation`, `price`, `currency`, `contact_link` | Listing content |
| `source_chat_id`, `source_message_id` | Origin message; unique together |
| `status` | `draft / published / sold / expired / removed` |
| `expires_at` | Default `created_at + 30 days` |

Public read policy allows anonymous `select` only for `status = 'published' AND
expires_at > now()`; all other access requires `is_admin()`.

---

## Admin

### `admin_users`
Simple allowlist for admin access.
| `user_id` uuid PK → auth.users | `email` | `created_at` |

### `admin_user_lifecycle_daily`
App-owned aggregate counters used by the admin users dashboard. It stores no deleted-user
identifiers and is inaccessible to browser roles.
| `metric_date` date PK | `registered_count` integer | `removed_count` integer |

The `admin_users_dashboard_stats()` service-role-only function returns exact connected-
today, registration/removal-today, current-user, and all-time recorded-trip counts. The
`profiles` insert/delete triggers maintain the daily lifecycle counters in Europe/Minsk
time.

The service-role-only `admin_users_attention_queue()` function derives an admin-only
follow-up queue from profile, snapshot, release, entitlement, and admin-role facts. It
persists no additional user data.

### `admin_audit_log`
Audit log of administrative actions performed via admin dashboard (`20260917140000`).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `admin_user_id` | uuid FK → auth.users | Performing admin account |
| `action` | text | Action type (e.g. `grant_premium`, `revoke_premium`, `record_donation`) |
| `target_user_id` | uuid FK → auth.users | Target account |
| `details` | jsonb | Operational metadata |
| `created_at` | timestamptz | |

---

### `admin_activity_daily_rollups`
Precomputed daily user activity rollups accelerating the admin users dashboard (`20261007170000`).

| Column | Type | Notes |
|---|---|---|
| `user_id` / `date` | uuid / date PK | Account and UTC calendar date |
| `telemetry_sample_count` | integer | Ingested telemetry count on that date |
| `charging_session_count` | integer | Active charging sessions on that date |
| `trip_count` | integer | Active trips on that date |
| `last_seen_at` | timestamptz | Latest activity timestamp |
| `latest_mate_version` | text | Latest client version seen on that date |
| `created_at` | timestamptz | |

---

## Key Functions / RPCs

**Postgres functions / RPCs** (defined in `supabase/migrations/`):

| Function | Purpose |
|---|---|
| `bydmate_ingest_telemetry(…)` | Core ingest: writes sample → live snapshot → trip logic → hourly rollup |
| `bydmate_ingest_telemetry_batch(…)` | Batch variant accepting `jsonb[]` |
| `bydmate_discard_trip_if_junk(…)` | Server-side junk trip discard (Rule A/B/C) — see [TRIPS.md](TRIPS.md) |
| `bydmate_finalize_trip_energy(…)` | Compute trip regen/traction energy at close |
| `bydmate_ingest_trip_summaries(…)` | Batch upsert for BYD-side `energydata` trip-log imports (no ADB, no telemetry samples) — `source = 'byd_energydata'` |
| `increment_knowledge_article_view(p_slug)` | `SECURITY DEFINER` view-count increment for `knowledge_article_views` |
| `bydmate_simplify_trip_track(p_trip_id)` | Ramer-Douglas-Peucker GPS simplification |
| `simplify_aged_bydmate_trip_tracks()` | Batch simplification for trips older than 48 h |
| `purge_old_bydmate_telemetry_by_tier()` | **Current** retention purge (free: 30d raw / 3y hourly; Premium+Admin: retained while the account is active; stale live GPS cleared after 24h; finalization audits always 30d); scheduled by pg_cron |
| `is_user_premium(user_id)` | Effective premium check (admin OR flag OR term) |

> Superseded purge functions kept in history only: `purge_old_bydmate_telemetry()`
> (legacy global 90d/3y) and `bydmate_prune_telemetry_samples()`. The pg_cron job
> `purge-bydmate-telemetry` calls `purge_old_bydmate_telemetry_by_tier()`.

**Application logic (TypeScript, not Postgres RPCs)** — run from the ingest route, not
the database:

| Function | Purpose | File |
|---|---|---|
| `processVoltflowMateAutoChargingSessions()` | Auto start/stop charging sessions on ingest | `src/features/charging/_server/charging-auto-session.ts` |
| `reconcileChargingSessionsForUser()` | Repair broken session rows | `src/features/charging/_server/charging-session-reconcile.ts` |

---

## Enums

| Enum | Values |
|---|---|
| `vehicle_command_status` | `pending, sent, executed, failed` |
| `charging_tariff_type` | `home, commercial_ac, fast_dc` |
| `charging_provider_type` | `home, malanka, evika, forevo, zaryadka, batterfly, custom, user_provider` |

---

## Retention & Housekeeping

Scheduled daily by the pg_cron job `purge-bydmate-telemetry` →
`purge_old_bydmate_telemetry_by_tier()` (registered in `20260624130000`; tiers set by
`20260617133000` → `20260617135500` → `20260626130000`).

| Data | Free | Premium + Admin |
|---|---|---|
| `bydmate_telemetry_samples` (raw) | 30 days | Retained while the account is active |
| `bydmate_trip_track_points` | 30 days | Retained while the account is active |
| `bydmate_telemetry_hourly` | 3 years | Retained while the account is active |
| `bydmate_trip_finalization_audits` | 30 days | 30 days |

- `is_user_premium()` already returns true for admins, so premium + admin are fully exempt.
- Free-account `bydmate_trip_track_points` are simplified (RDP) after 48 h before their
  30-day expiry. Premium/Admin raw route points are retained unchanged while the account is active.
- A stale `bydmate_live_snapshots` row keeps non-location status but has exact GPS removed
  from both `location` and `raw_payload` after 24 hours without a new received sample.
- `bydmate_telemetry_points` (v1): orphaned, not pruned automatically.

---

## Storage (buckets & RLS)

Supabase Storage buckets live in the `storage` schema. `storage.objects` has
**RLS enabled**, so writes require explicit policies — `public = true` only
grants public **read**, never write.

| Bucket | Public read | Purpose |
|---|---|---|
| `knowledge-accessories` | ✅ | Accessory images |
| `knowledge-articles` | ✅ | Article images |
| `knowledge-spare-parts` | ✅ | Spare-part images |
| `service-attachments` | ✅ | Service-record receipts/photos |
| `cluster-backgrounds` | ❌ | Cluster projection backgrounds |

**Write policies (migration `20260630120000`):** insert/update/delete on all
five buckets are restricted to admins — the policy checks
`exists (select 1 from public.admin_users where user_id = auth.uid())`.
The app uploads via the SSR client (anon key + user JWT → role `authenticated`),
so without these policies every upload is denied and the admin create/edit
actions 500 at the upload step (root cause found 2026-06-30).
