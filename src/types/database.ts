export type SessionStatus = "idle" | "charging" | "completed" | "stopped";
export type ChargingTariffType = "home" | "commercial_ac" | "fast_dc";
export type ChargingProviderType =
  | "home"
  | "malanka"
  | "evika"
  | "forevo"
  | "zaryadka"
  | "batterfly"
  | "user_provider"
  | "custom";

export type ChargingSessionOrigin =
  "legacy" | "manual_receipt" | "telemetry_recovered";

import type { PressureUnit } from "@/lib/pressure-units";

export type Profile = {
  id: string;
  email: string | null;
  preferred_currency: "EUR" | "USD" | "BYN" | "RUB";
  preferred_locale: "en" | "be" | "ru";
  preferred_pressure_unit: PressureUnit;
  default_price_per_kwh: number;
  home_price_per_kwh: number;
  commercial_ac_price_per_kwh: number;
  fast_dc_price_per_kwh: number;
  telegram_id?: number | null;
  telegram_username?: string | null;
  notify_channel?: "web_push" | "telegram" | "both";
  aux_battery_alerts_enabled?: boolean;
  /** User-owned Analytics-tab card order (ids per `src/lib/analytics-card-order.ts`); null = default. */
  analytics_card_order?: string[] | null;
  /** Android live lock-screen status pushes (tag-replaced); iOS endpoints are skipped. */
  live_status_mode?: "off" | "charging" | "charging_parked";
  /** IANA timezone used for user-owned tariff time windows; null = browser detection/fallback. */
  timezone?: string | null;
  is_premium: boolean;
  premium_until?: string | null;
  created_at: string;
};

import type { CarGeneration } from "@/lib/car-generations";
import type { AuxBatteryChemistry } from "@/lib/vehicle/aux-battery-chemistry";

export type Car = {
  id: string;
  user_id: string;
  name: string;
  model_generation: CarGeneration;
  battery_chemistry: AuxBatteryChemistry | null;
  battery_capacity_kwh: number;
  default_charger_power_kw: number;
  /** AC efficiency — home and commercial. Fast DC uses fast_dc_efficiency_percent. */
  default_efficiency_percent: number;
  fast_dc_efficiency_percent: number;
  /** Range is estimated down to this SOC instead of 0%. 5%-step value, 0 = drain to empty. */
  range_reserve_soc_percent: number;
  home_charger_lat?: number | null;
  home_charger_lon?: number | null;
  home_charger_radius_m?: number | null;
  vehicle_alias?: string | null;
  created_at: string;
};

export type ChargingSessionRow = {
  id: string;
  user_id: string;
  car_id: string;
  start_percent: number;
  current_percent: number;
  target_percent: number;
  battery_capacity_kwh: number;
  charger_power_kw: number;
  efficiency_percent: number;
  tariff_type: ChargingTariffType;
  provider_type: ChargingProviderType;
  user_provider_id: string | null;
  tariff_manual: boolean;
  tariff_selected_at: string | null;
  price_per_kwh: number;
  /** Snapshot of the user's tariff time windows + base price + IANA timezone captured
   *  when the session started (or was recovered). Null means flat price_per_kwh. */
  tariff_schedule?: SessionTariffSchedule | null;
  energy_overridden: boolean;
  /** Set when charged_energy_kwh/estimated_cost/price_per_kwh were replaced with a
   *  provider-billed correction (see correctChargingSessionEnergy); null otherwise. */
  energy_corrected_at: string | null;
  /** True when the user hand-entered this row for a charge ingest never detected
   *  (see createManualChargingSession). Energy/cost are receipt figures; SOC and charger
   *  power are derived from them, so the row is excluded from efficiency learning. */
  manual_entry: boolean;
  /** How this completed-history row was created. */
  session_origin: ChargingSessionOrigin;
  /** Idempotency key for owner-confirmed telemetry recovery; null for ordinary sessions. */
  recovery_key: string | null;
  charged_energy_kwh: number;
  estimated_cost: number;
  status: SessionStatus;
  started_at: string | null;
  stopped_at: string | null;
  /** Max cell delta while charging near the session's end SOC; captured at close. */
  end_max_cell_delta_v: number | null;
  end_delta_soc: number | null;
  /** Median cell delta over the same top-of-charge window; noise-robust companion to end_max_cell_delta_v. */
  end_median_cell_delta_v: number | null;
  /** Car-reported range (km) at end of charge — a historical prediction artifact,
   *  never an input to the live estimate. Null on client rows whose SELECT omits it. */
  end_range_est_km: number | null;
  /** SOC (%) the car reported `end_range_est_km` at; the km-per-% anchor. */
  end_range_soc: number | null;
  /** Voltflow model estimate (km) at the same anchor SOC (range-prediction-capture). */
  end_voltflow_est_km: number | null;
  created_at: string;
  updated_at: string;
};

export type ChargingTariffLocationRow = {
  id: string;
  user_id: string;
  name: string;
  lat: number;
  lng: number;
  radius_m: number;
  tariff_type: ChargingTariffType;
  provider_type: ChargingProviderType;
  user_provider_id: string | null;
  price_per_kwh_override: number | null;
  created_at: string;
  updated_at: string;
};

export type UserProviderRow = {
  id: string;
  user_id: string;
  label: string;
  home_price_per_kwh: number;
  commercial_ac_price_per_kwh: number;
  fast_dc_price_per_kwh: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
};

/** One user-owned local time window for a provider/tariff price schedule.
 *  Minutes are local minutes-of-day 0–1439; start > end wraps past midnight. */
export type UserTariffTimeWindowRow = {
  id: string;
  user_id: string;
  /** Null = the profile's custom/default price source. */
  user_provider_id: string | null;
  tariff_type: ChargingTariffType;
  label: string | null;
  start_minute: number;
  end_minute: number;
  price_per_kwh: number;
  created_at: string;
  updated_at: string;
};

export type SessionTariffScheduleWindow = {
  label: string | null;
  /** Local minutes-of-day, 0–1439. startMinute > endMinute wraps past midnight. */
  startMinute: number;
  endMinute: number;
  pricePerKwh: number;
};

/** Immutable per-session snapshot of the tariff time windows active at session start. */
export type SessionTariffSchedule = {
  timezone: string;
  basePricePerKwh: number;
  windows: SessionTariffScheduleWindow[];
};

/** One line in a schedule cost split: either a configured window or uncovered base time. */
export type TariffBreakdownItem = {
  kind: "base" | "window";
  label: string | null;
  startMinute: number | null;
  endMinute: number | null;
  pricePerKwh: number;
  seconds: number;
  energyKwh: number;
  cost: number;
};

export type TariffCostSplit = {
  totalEnergyKwh: number;
  totalCost: number;
  weightedPricePerKwh: number;
  items: TariffBreakdownItem[];
};

/** One row per provider-corrected session: the measured efficiency (SOC-delta battery kWh
 *  ÷ provider-billed kWh) plus a snapshot of that session's telemetry context. Aggregated
 *  per car+tariff_type to suggest an updated Car efficiency field. */
export type ChargingEfficiencyObservationRow = {
  id: string;
  user_id: string;
  car_id: string;
  session_id: string;
  tariff_type: ChargingTariffType;
  measured_efficiency_percent: number;
  soc_delta_percent: number;
  battery_capacity_kwh: number;
  billed_energy_kwh: number;
  billed_total_cost: number;
  avg_battery_temp_c: number | null;
  avg_outside_temp_c: number | null;
  avg_charge_power_kw: number | null;
  telemetry_sample_count: number;
  computed_at: string;
};

export type ChargingSessionComputed = ChargingSessionRow & {
  derived: {
    currentPercent: number;
    chargedEnergyKwh: number;
    estimatedCost: number;
    elapsedSeconds: number;
    remainingSeconds: number;
    isComplete: boolean;
  };
};

export type PushSubscriptionRow = {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  expiration_time: number | null;
  created_at: string;
  updated_at: string;
};

export type VoltflowMateTelemetry = {
  soc?: number | null;
  speed_kmh?: number | null;
  power_kw?: number | null;
  battery_temp_c?: number | null;
  cabin_temp_c?: number | null;
  outside_temp_c?: number | null;
  battery_voltage_v?: number | null;
  charge_current_a?: number | null;
  aux_voltage_v?: number | null;
  cell_voltage_min_v?: number | null;
  cell_voltage_max_v?: number | null;
  cell_delta_v?: number | null;
  diplus_min_cell_voltage_v?: number | null;
  diplus_max_cell_voltage_v?: number | null;
  diplus_cell_delta_v?: number | null;
  odometer_km?: number | null;
  soh_percent?: number | null;
  is_charging?: boolean | null;
  charge_power_kw?: number | null;
  charge_type?: string | null;
  kwh_charged?: number | null;
  range_est_km?: number | null;
  current_trip_distance_km?: number | null;
  current_trip_consumption_kwh_100km?: number | null;
};

export type VoltflowMateDiplus = {
  soc?: number | null;
  speed_kmh?: number | null;
  mileage_km?: number | null;
  power_kw?: number | null;
  charge_gun_state?: string | number | null;
  charging_status?: string | number | null;
  battery_capacity_kwh?: number | null;
  total_elec_consumption_kwh?: number | null;
  voltage_12v?: number | null;
  max_cell_voltage_v?: number | null;
  min_cell_voltage_v?: number | null;
  cell_delta_v?: number | null;
  avg_battery_temp_c?: number | null;
  exterior_temp_c?: number | null;
  gear?: string | number | null;
  power_state?: string | number | null;
  inside_temp_c?: number | null;
  ac_status?: string | number | boolean | null;
  ac_temp_c?: number | null;
  fan_level?: number | null;
  ac_circ?: number | null;
  door_fl?: string | number | boolean | null;
  door_fr?: string | number | boolean | null;
  door_rl?: string | number | boolean | null;
  door_rr?: string | number | boolean | null;
  window_fl_percent?: number | null;
  window_fr_percent?: number | null;
  window_rl_percent?: number | null;
  window_rr_percent?: number | null;
  sunroof_percent?: number | null;
  trunk?: string | number | boolean | null;
  hood?: string | number | boolean | null;
  tire_press_fl_kpa?: number | null;
  tire_press_fr_kpa?: number | null;
  tire_press_rl_kpa?: number | null;
  tire_press_rr_kpa?: number | null;
  drive_mode?: string | number | null;
  work_mode?: string | number | null;
  auto_park?: string | number | boolean | null;
  rain?: string | number | boolean | null;
  light_low?: string | number | boolean | null;
  drl?: string | number | boolean | null;
  sunshade_percent?: number | null;
  sentry_state?: string | number | null;
  sentry_provider?: string | null;
  sentry_active?: boolean | null;
  stall_sentry_mode?: string | null;
  remote_lock_state?: string | number | null;
  /** Driver door: 1 unlocked, 2 locked. */
  lock_fl?: string | number | null;
  /** di+ 2.0.0b8+ BYD BMS state, same enum as autoservice.bms_state. */
  bms_state?: number | null;
  /** di+ 2.0.0b8+ BYD getChargingPower(); reads 0 on AC — diagnostic only. */
  charge_power_raw_kw?: number | null;
  max_charge_power_kw?: number | null;
};

export type VehicleCommandStatus =
  "pending" | "sent" | "done" | "failed" | "rejected";

export type VehicleCommandRow = {
  id: string;
  user_id: string;
  vehicle_id: string;
  type: string;
  params: Record<string, unknown>;
  status: VehicleCommandStatus;
  result: Record<string, unknown> | null;
  created_at: string;
  executed_at: string | null;
};

export type VehicleCommandScheduleRow = {
  id: string;
  user_id: string;
  vehicle_id: string;
  type: string;
  params: Record<string, unknown>;
  run_time: string;
  days_of_week: number[];
  time_zone: string;
  enabled: boolean;
  next_run_at: string;
  last_enqueued_at: string | null;
  created_at: string;
  updated_at: string;
};

export type VoltflowMateLocation = {
  lat?: number | null;
  lon?: number | null;
  accuracy_m?: number | null;
  bearing_deg?: number | null;
};

export type VoltflowMateLiveSnapshotRow = {
  id: string;
  vehicle_id: string;
  user_id: string;
  source: "BYDMate";
  schema_version: 1;
  device_time: string;
  received_at: string;
  telemetry: VoltflowMateTelemetry;
  diplus?: VoltflowMateDiplus;
  location: VoltflowMateLocation;
  raw_payload: unknown;
  updated_at: string;
  diplus_min_cell_voltage_v?: number | null;
  diplus_max_cell_voltage_v?: number | null;
  diplus_cell_delta_v?: number | null;
  diplus_mileage_km?: number | null;
  diplus_voltage_12v?: number | null;
  diplus_gear?: string | number | null;
  diplus_bms_state?: number | null;
  diplus_charge_power_raw_kw?: number | null;
  diplus_max_charge_power_kw?: number | null;
  mate_version?: string | null;
  autoservice_soc_percent?: number | null;
  autoservice_power_kw?: number | null;
  autoservice_gun_state?: number | null;
  autoservice_bms_state?: number | null;
  autoservice_charge_capacity_kwh?: number | null;
  autoservice_charge_battery_volt?: number | null;
  autoservice_battery_type?: number | null;
  autoservice_lifetime_mileage_km?: number | null;
  autoservice_lifetime_kwh?: number | null;
};

export type MateAppReleaseRow = {
  id: string;
  version: string;
  version_code: number | null;
  apk_url: string | null;
  release_notes: string | null;
  published_at: string;
  created_at: string;
};

export type VoltflowMateTelemetryPointRow = Omit<
  VoltflowMateLiveSnapshotRow,
  "updated_at"
> & {
  id: string;
};

export type VoltflowMateTelemetrySampleRow = {
  id: string;
  vehicle_id: string;
  user_id: string;
  device_time: string;
  received_at: string;
  telemetry: VoltflowMateTelemetry;
  diplus?: VoltflowMateDiplus;
  diplus_charge_gun_state?: string | number | null;
  diplus_min_cell_voltage_v?: number | null;
  diplus_max_cell_voltage_v?: number | null;
  diplus_cell_delta_v?: number | null;
  diplus_bms_state?: number | null;
  diplus_charge_power_raw_kw?: number | null;
  diplus_max_charge_power_kw?: number | null;
  autoservice_soc_percent?: number | null;
  autoservice_power_kw?: number | null;
  autoservice_gun_state?: number | null;
  autoservice_bms_state?: number | null;
  autoservice_charge_capacity_kwh?: number | null;
  autoservice_charge_battery_volt?: number | null;
  autoservice_battery_type?: number | null;
  autoservice_lifetime_mileage_km?: number | null;
  autoservice_lifetime_kwh?: number | null;
};

export type VoltflowMateTripRow = {
  id: string;
  user_id: string;
  vehicle_id: string;
  started_at: string;
  ended_at: string | null;
  last_device_time: string;
  sample_count: number;
  track_point_count: number;
  distance_km: number | null;
  trip_meter_baseline_km?: number | null;
  soc_start: number | null;
  soc_end: number | null;
  max_speed_kmh: number | null;
  avg_speed_kmh: number | null;
  avg_consumption_kwh_100km: number | null;
  regen_energy_kwh?: number | null;
  traction_energy_kwh?: number | null;
  power_sample_count?: number;
  source?: "telemetry" | "byd_energydata";
  fuel_kwh?: number | null;
  client_trip?: boolean | null;
};

export type VoltflowMateTripTrackPointRow = {
  id?: string;
  trip_id?: string;
  user_id?: string;
  device_time: string;
  lat: number;
  lon: number;
  accuracy_m: number | null;
  bearing_deg: number | null;
  speed_kmh: number | null;
  power_kw: number | null;
  soc: number | null;
};

export type VoltflowMateRouteLabelRow = {
  user_id: string;
  vehicle_id: string;
  route_id: string;
  name: string | null;
  is_park: boolean;
  created_at: string;
  updated_at: string;
};
