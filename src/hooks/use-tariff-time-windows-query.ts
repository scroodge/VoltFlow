"use client";

import { useQuery } from "@tanstack/react-query";

import { mapUserTariffTimeWindow } from "@/lib/db-map";
import { isDevAppRoute } from "@/lib/dev/dev-fetch";
import { queryKeys } from "@/lib/query-keys";
import { createClient } from "@/lib/supabase/client";
import type { UserTariffTimeWindowRow } from "@/types/database";

async function fetchTariffTimeWindows(): Promise<UserTariffTimeWindowRow[]> {
  if (isDevAppRoute()) return [];
  const supabase = createClient();
  const { data: userData } = await supabase.auth.getUser();
  const user = userData.user;
  if (!user) return [];

  const { data, error } = await supabase
    .from("user_tariff_time_windows")
    .select("*")
    .eq("user_id", user.id);
  if (error) throw error;

  return (data ?? []).map((row) =>
    mapUserTariffTimeWindow(row as Record<string, unknown>),
  );
}

export function useTariffTimeWindowsQuery() {
  return useQuery({
    queryKey: queryKeys.tariffTimeWindows,
    queryFn: fetchTariffTimeWindows,
  });
}
