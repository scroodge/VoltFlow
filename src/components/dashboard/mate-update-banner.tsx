"use client";

import { ArrowUpCircle, X } from "lucide-react";
import { useSyncExternalStore } from "react";

import { useMateReleaseQuery } from "@/hooks/use-mate-release-query";
import { useTranslation } from "@/hooks/use-translation";
import { summarizeReleaseNotes } from "@/lib/mate-release-summary";
import {
  dismissMateUpdateBanner,
  getLocalDateKey,
  type MateUpdateDismissState,
  shouldShowMateUpdateBanner,
} from "@/lib/mate-update-dismiss";
import { isMateUpdateAvailable } from "@/lib/mate-version";

const DISMISS_EVENT = "voltflow:mate-update-dismiss";
let sessionDismissal: MateUpdateDismissState | null = null;

function subscribeToDismissal(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(DISMISS_EVENT, onChange);
  window.addEventListener("focus", onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(DISMISS_EVENT, onChange);
    window.removeEventListener("focus", onChange);
  };
}

/**
 * Dismissible banner when the VoltFlow Mate build on the car is older than the
 * latest published release. Shown across main tabs via MobileShell.
 */
export function MateUpdateBanner({
  installedVersion,
}: {
  installedVersion: string | null | undefined;
}) {
  const { t } = useTranslation();
  const { data: release } = useMateReleaseQuery();

  const latestVersion = release?.version ?? null;
  const updateAvailable = isMateUpdateAvailable(installedVersion, latestVersion);
  const releaseSummary = summarizeReleaseNotes(release?.release_notes);

  const visible = useSyncExternalStore(
    subscribeToDismissal,
    () => updateAvailable
      && !(sessionDismissal != null && sessionDismissal.version === latestVersion?.trim()
        && sessionDismissal.dismissedOn === getLocalDateKey())
      && shouldShowMateUpdateBanner(latestVersion),
    () => false,
  );
  if (!updateAvailable || !latestVersion || !visible) return null;

  const handleDismiss = () => {
    sessionDismissal = { version: latestVersion.trim(), dismissedOn: getLocalDateKey() };
    dismissMateUpdateBanner(latestVersion);
    window.dispatchEvent(new Event(DISMISS_EVENT));
  };

  return (
    <div className="flex items-start gap-3 rounded-2xl border border-[var(--voltflow-cyan)]/35 bg-[var(--voltflow-cyan)]/[0.06] p-4">
      <ArrowUpCircle
        className="mt-0.5 size-5 shrink-0 text-[var(--voltflow-cyan)]"
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="font-heading text-sm font-bold tracking-normal text-foreground">
          {t("dashboard.mateUpdateTitle")}
        </p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {t("dashboard.mateUpdateBody", {
            version: latestVersion,
            installed: installedVersion ?? "—",
          })}
        </p>
        {releaseSummary ? (
          <p className="mt-1 text-xs leading-5 text-muted-foreground/80">{releaseSummary}</p>
        ) : null}
        <p className="mt-2 text-xs font-semibold text-[var(--voltflow-cyan)]">
          {t("dashboard.mateUpdateInstall")}
        </p>
      </div>
      <button
        type="button"
        onClick={handleDismiss}
        aria-label={t("dashboard.mateUpdateDismiss") as string}
        className="rounded-full p-1 text-muted-foreground transition hover:bg-white/[0.06] hover:text-foreground"
      >
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
