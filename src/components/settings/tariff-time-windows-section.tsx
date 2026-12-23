"use client";

import { Clock, Loader2, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProfileQuery } from "@/hooks/use-profile-query";
import { useTariffTimeWindowsQuery } from "@/hooks/use-tariff-time-windows-query";
import { useTranslation } from "@/hooks/use-translation";
import { useUpdateProfile } from "@/hooks/use-update-profile";
import { useUserProvidersQuery } from "@/hooks/use-user-providers-query";
import {
  DEFAULT_TARIFF_TIMEZONE,
  isValidTimeZone,
  minuteToTimeInput,
  parseTimeInputToMinute,
  validateTariffWindows,
} from "@/features/charging/_domain/tariff-schedule";
import { parseDecimalInput } from "@/lib/number-input";
import { queryKeys } from "@/lib/query-keys";
import { createClient } from "@/lib/supabase/client";
import type {
  ChargingTariffType,
  UserTariffTimeWindowRow,
} from "@/types/database";

const tariffTypes: ChargingTariffType[] = ["home", "commercial_ac", "fast_dc"];

type DraftWindow = {
  key: string;
  label: string;
  startTime: string;
  endTime: string;
  price: string;
};

let draftWindowCounter = 0;
function nextDraftKey() {
  draftWindowCounter += 1;
  return `tw-${Date.now()}-${draftWindowCounter}`;
}

function draftFromRow(row: UserTariffTimeWindowRow): DraftWindow {
  return {
    key: row.id,
    label: row.label ?? "",
    startTime: minuteToTimeInput(row.start_minute),
    endTime: minuteToTimeInput(row.end_minute),
    price: String(row.price_per_kwh),
  };
}

function formatTimeDraft(value: string): string {
  const padded = /^\d:/.test(value.trim()) ? `0${value.trim()}` : value.trim();
  const digits = padded.replace(/\D/g, "").slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
}

function detectBrowserTimezone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(zone) ? zone : null;
  } catch {
    return null;
  }
}

export function TariffTimeWindowsSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: profile } = useProfileQuery();
  const profileUserId = profile?.id ?? null;
  const updateProfile = useUpdateProfile();
  const { data: userProviderRows = [] } = useUserProvidersQuery();
  const { data: windowRows, isPending: windowsPending } =
    useTariffTimeWindowsQuery();

  const [sourceValue, setSourceValue] = useState<string>("custom");
  const [tariffType, setTariffType] =
    useState<ChargingTariffType>("home");
  const [draft, setDraft] = useState<DraftWindow[]>([]);
  const [saving, setSaving] = useState(false);
  const initializedKeyRef = useRef<string | null>(null);

  const ownerId =
    sourceValue === "custom" ? null : sourceValue.replace(/^up_/, "");
  const selectionKey = `${ownerId ?? "custom"}:${tariffType}`;

  const sourceOptions = useMemo(
    () => [
      {
        value: "custom",
        label: t("settings.tariffTimeWindows.customSource") as string,
      },
      ...userProviderRows.map((provider) => ({
        value: `up_${provider.id}`,
        label: provider.label,
      })),
    ],
    [t, userProviderRows],
  );

  const detectedTimezone = detectBrowserTimezone();
  const timezone =
    detectedTimezone ??
    (isValidTimeZone(profile?.timezone)
      ? profile.timezone
      : DEFAULT_TARIFF_TIMEZONE);

  const selectedProvider = useMemo(
    () =>
      ownerId
        ? userProviderRows.find((provider) => provider.id === ownerId) ?? null
        : null,
    [ownerId, userProviderRows],
  );

  const basePrice = useMemo(() => {
    if (selectedProvider) {
      if (tariffType === "home") return selectedProvider.home_price_per_kwh;
      if (tariffType === "commercial_ac") {
        return selectedProvider.commercial_ac_price_per_kwh;
      }
      return selectedProvider.fast_dc_price_per_kwh;
    }
    if (tariffType === "home") {
      return profile?.home_price_per_kwh ?? profile?.default_price_per_kwh ?? 0;
    }
    if (tariffType === "commercial_ac") {
      return profile?.commercial_ac_price_per_kwh ?? 0;
    }
    return profile?.fast_dc_price_per_kwh ?? 0;
  }, [profile, selectedProvider, tariffType]);

  // Load the saved rows for the selected source + tariff type. Only reload when
  // the selection or the stored snapshot changes, never on an unrelated refetch.
  const rowsSignature = useMemo(
    () =>
      (windowRows ?? [])
        .filter(
          (row) =>
            (row.user_provider_id ?? null) === ownerId &&
            row.tariff_type === tariffType,
        )
        .map((row) => `${row.id}:${row.updated_at}`)
        .sort()
        .join("|"),
    [ownerId, tariffType, windowRows],
  );

  useEffect(() => {
    if (windowRows === undefined) return;
    const key = `${selectionKey}::${rowsSignature}`;
    if (initializedKeyRef.current === key) return;
    initializedKeyRef.current = key;
    setDraft(
      windowRows
        .filter(
          (row) =>
            (row.user_provider_id ?? null) === ownerId &&
            row.tariff_type === tariffType,
        )
        .map(draftFromRow),
    );
  }, [ownerId, rowsSignature, selectionKey, tariffType, windowRows]);

  const addWindow = () => {
    setDraft((prev) => [
      ...prev,
      {
        key: nextDraftKey(),
        label: "",
        startTime: "23:00",
        endTime: "07:00",
        price: String(basePrice),
      },
    ]);
  };

  const applyDayNightPreset = () => {
    const dayPrice = Number.isFinite(basePrice) && basePrice >= 0 ? basePrice : 0;
    const nightPrice = Number((dayPrice / 2).toFixed(4));
    setDraft([
      {
        key: nextDraftKey(),
        label: t("settings.tariffTimeWindows.dayWindow") as string,
        startTime: "07:00",
        endTime: "23:00",
        price: String(dayPrice),
      },
      {
        key: nextDraftKey(),
        label: t("settings.tariffTimeWindows.nightWindow") as string,
        startTime: "23:00",
        endTime: "07:00",
        price: String(nightPrice),
      },
    ]);
  };

  const updateWindow = (
    key: string,
    patch: Partial<Omit<DraftWindow, "key">>,
  ) => {
    setDraft((prev) =>
      prev.map((window) =>
        window.key === key ? { ...window, ...patch } : window,
      ),
    );
  };

  const removeWindow = (key: string) => {
    setDraft((prev) => prev.filter((window) => window.key !== key));
  };

  const handleSave = () => {
    if (!profileUserId || saving) return;
    const parsedWindows: {
      label: string | null;
      startMinute: number;
      endMinute: number;
      pricePerKwh: number;
    }[] = [];
    for (const window of draft) {
      const startMinute = parseTimeInputToMinute(window.startTime);
      const endMinute = parseTimeInputToMinute(window.endTime);
      const pricePerKwh = parseDecimalInput(window.price);
      if (startMinute == null || endMinute == null || startMinute === endMinute) {
        toast.error(
          t("settings.tariffTimeWindows.invalidWindow") as string,
        );
        return;
      }
      if (!Number.isFinite(pricePerKwh) || pricePerKwh < 0) {
        toast.error(t("settings.tariffTimeWindows.invalidPrice") as string);
        return;
      }
      parsedWindows.push({
        label: window.label.trim() || null,
        startMinute,
        endMinute,
        pricePerKwh,
      });
    }
    const validation = validateTariffWindows(parsedWindows);
    if (!validation.ok) {
      const errorKey =
        validation.error === "overlap"
          ? "settings.tariffTimeWindows.overlap"
          : validation.error === "invalid_price"
            ? "settings.tariffTimeWindows.invalidPrice"
            : "settings.tariffTimeWindows.invalidWindow";
      toast.error(t(errorKey) as string);
      return;
    }

    setSaving(true);
    void (async () => {
      const supabase = createClient();
      const detectedTimezone = detectBrowserTimezone();
      if (detectedTimezone && detectedTimezone !== profile?.timezone) {
        const result = await updateProfile({ timezone: detectedTimezone });
        if (!result.ok) throw new Error(result.error);
      }

      const existingRows = (windowRows ?? []).filter(
        (row) =>
          (row.user_provider_id ?? null) === ownerId &&
          row.tariff_type === tariffType,
      );

      let insertedIds: string[] = [];
      if (parsedWindows.length > 0) {
        const { data: inserted, error: insertError } = await supabase
          .from("user_tariff_time_windows")
          .insert(
            parsedWindows.map((window) => ({
              user_id: profileUserId,
              user_provider_id: ownerId,
              tariff_type: tariffType,
              label: window.label,
              start_minute: window.startMinute,
              end_minute: window.endMinute,
              price_per_kwh: window.pricePerKwh,
            })),
          )
          .select("id");
        if (insertError) throw new Error(insertError.message);
        insertedIds = ((inserted ?? []) as { id: string }[]).map((row) => row.id);
      }

      if (existingRows.length > 0) {
        const { error: deleteError } = await supabase
          .from("user_tariff_time_windows")
          .delete()
          .in(
            "id",
            existingRows.map((row) => row.id),
          )
          .eq("user_id", profileUserId);
        if (deleteError) {
          if (insertedIds.length > 0) {
            await supabase
              .from("user_tariff_time_windows")
              .delete()
              .in("id", insertedIds)
              .eq("user_id", profileUserId);
          }
          throw new Error(deleteError.message);
        }
      }

      initializedKeyRef.current = null;
      await qc.invalidateQueries({ queryKey: queryKeys.tariffTimeWindows });
      toast.success(t("settings.tariffTimeWindows.saved") as string);
    })()
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setSaving(false);
      });
  };

  return (
    <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold tracking-tight">
            {t("settings.tariffTimeWindows.title") as string}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.tariffTimeWindows.body") as string}
          </p>
        </div>
        <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>
          {t("settings.tariffTimeWindows.timezone", { timezone }) as string}
        </span>
        <span>·</span>
        <span>
          {t("settings.tariffTimeWindows.basePrice", {
            price: String(basePrice),
          }) as string}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">
            {t("settings.tariffTimeWindows.sourceLabel") as string}
          </Label>
          <Select
            value={sourceValue}
            onValueChange={(value) => setSourceValue(value ?? "custom")}
            items={sourceOptions}
          >
            <SelectTrigger className="h-10 w-full rounded-xl text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sourceOptions.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">
            {t("settings.tariffTimeWindows.tariffTypeLabel") as string}
          </Label>
          <Select
            value={tariffType}
            onValueChange={(value) =>
              setTariffType(value as ChargingTariffType)
            }
            items={tariffTypes.map((value) => ({
              value,
              label: t(
                `charging.tariff.types.${value}` as Parameters<typeof t>[0],
              ) as string,
            }))}
          >
            <SelectTrigger className="h-10 w-full rounded-xl text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {tariffTypes.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(
                    `charging.tariff.types.${value}` as Parameters<typeof t>[0],
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {draft.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {windowsPending
            ? t("settings.tariffTimeWindows.loading") as string
            : (t("settings.tariffTimeWindows.empty") as string)}
        </p>
      ) : (
        <div className="space-y-2">
          {draft.map((window) => (
            <div
              key={window.key}
              className="space-y-1.5 rounded-xl border border-white/[0.06] p-2"
            >
              <div className="flex items-center gap-2">
                <Input
                  value={window.label}
                  onChange={(event) =>
                    updateWindow(window.key, { label: event.target.value })
                  }
                  placeholder={
                    t("settings.tariffTimeWindows.labelPlaceholder") as string
                  }
                  aria-label={
                    t("settings.tariffTimeWindows.labelPlaceholder") as string
                  }
                  className="h-9 rounded-lg text-sm"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={
                    t("settings.tariffTimeWindows.removeWindow") as string
                  }
                  className="size-8 shrink-0 rounded-lg text-muted-foreground hover:text-destructive"
                  onClick={() => removeWindow(window.key)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-0.5">
                    <Label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {t("settings.tariffTimeWindows.startLabel") as string}
                    </Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="HH:MM"
                      maxLength={5}
                      value={window.startTime}
                      onChange={(event) =>
                        updateWindow(window.key, {
                          startTime: formatTimeDraft(event.target.value),
                        })
                      }
                      className="h-9 rounded-lg text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-0.5">
                    <Label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {t("settings.tariffTimeWindows.endLabel") as string}
                    </Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="HH:MM"
                      maxLength={5}
                      value={window.endTime}
                      onChange={(event) =>
                        updateWindow(window.key, {
                          endTime: formatTimeDraft(event.target.value),
                        })
                      }
                      className="h-9 rounded-lg text-sm tabular-nums"
                    />
                  </div>
                </div>
                <div className="space-y-0.5">
                  <Label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    {t("settings.tariffTimeWindows.priceLabel") as string}
                  </Label>
                  <Input
                    type="text"
                    inputMode="decimal"
                    pattern="[0-9]*[,.]?[0-9]*"
                    value={window.price}
                    onChange={(event) =>
                      updateWindow(window.key, { price: event.target.value })
                    }
                    className="h-9 w-full rounded-lg text-sm"
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 rounded-full text-xs"
          onClick={addWindow}
        >
          <Plus className="mr-1 size-3.5" />
          {t("settings.tariffTimeWindows.addWindow") as string}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 rounded-full text-xs"
          onClick={applyDayNightPreset}
        >
          {t("settings.tariffTimeWindows.dayNightPreset") as string}
        </Button>
      </div>

      <Button
        type="button"
        className="h-11 w-full rounded-full text-sm font-semibold"
        disabled={saving || !profileUserId}
        onClick={handleSave}
      >
        {saving ? <Loader2 className="animate-spin" /> : null}
        {t("settings.tariffTimeWindows.save") as string}
      </Button>
    </div>
  );
}
