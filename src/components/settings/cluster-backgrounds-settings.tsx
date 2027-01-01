"use client";

import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PremiumFeatureGate } from "@/components/premium/premium-feature-gate";
import { useEntitlementQuery } from "@/hooks/use-entitlement-query";
import { useTranslation } from "@/hooks/use-translation";

type BackgroundRow = {
  id: string;
  display_name: string;
  created_at: string;
};

export function ClusterBackgroundsSettings() {
  const { t } = useTranslation();
  const { data: entitlement, isLoading: entitlementLoading } = useEntitlementQuery();
  const [rows, setRows] = useState<BackgroundRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const load = useCallback((signal?: AbortSignal) =>
    fetch("/api/cluster-backgrounds", { credentials: "include", signal })
      .then(async (response) => ({
        response,
        payload: (await response.json()) as {
          ok?: boolean;
          backgrounds?: BackgroundRow[];
          error?: string;
        },
      }))
      .then(({ response, payload }) => {
        if (signal?.aborted) return;
        if (!response.ok || !payload.ok) {
          setError(payload.error ?? (t("settings.clusterBg.loadError") as string));
          setRows([]);
          return;
        }
        setError(null);
        setRows(payload.backgrounds ?? []);
      })
      .catch(() => {
        if (signal?.aborted) return;
        setError(t("settings.clusterBg.loadError") as string);
        setRows([]);
      }), [t]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function onUpload(file: File | null) {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch("/api/cluster-backgrounds", {
        method: "POST",
        body: form,
        credentials: "include",
      });
      const payload = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !payload.ok) {
        setError(payload.error ?? (t("settings.clusterBg.uploadError") as string));
        return;
      }
      await load();
    } finally {
      setUploading(false);
    }
  }

  if (entitlementLoading) return null;
  if (!entitlement?.isPremium) {
    return (
      <PremiumFeatureGate title={t("settings.premiumGates.clusterBgTitle")}>
        <p className="text-sm text-muted-foreground">
          {t("settings.premiumGates.clusterBgBody")}
        </p>
      </PremiumFeatureGate>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <div>
        <h3 className="text-sm font-medium">{t("settings.clusterBg.title")}</h3>
        <p className="text-muted-foreground text-xs">
          {t("settings.clusterBg.help")}
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="cluster-bg-upload">{t("settings.clusterBg.uploadLabel")}</Label>
        <Input
          id="cluster-bg-upload"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          disabled={uploading}
          onChange={(event) => void onUpload(event.target.files?.[0] ?? null)}
        />
      </div>
      {error ? <p className="text-destructive text-sm">{error}</p> : null}
      <ul className="space-y-1 text-sm">
        {rows.map((row) => (
          <li key={row.id} className="text-muted-foreground">
            {row.display_name}
          </li>
        ))}
      </ul>
      <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
        {t("settings.clusterBg.refresh")}
      </Button>
    </div>
  );
}
