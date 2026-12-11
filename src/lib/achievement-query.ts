import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { captureAuthIdentity, assertCurrentAuthIdentity } from "./auth";
import { readAllByKey, QUERY_PAGE_SIZE } from "./query-pagination";
import { readRetryDelay, shouldRetryRead } from "./network-errors";
import type { Workout } from "./types.ts";

/** Only used without an existing complete Legacy snapshot. No photos, targets, notes or days. */
export const achievementLegacyHistoryOptions = (
  profileId: string | null,
  userId: string | undefined,
) => {
  const revision = captureAuthIdentity();
  return queryOptions({
    queryKey: ["bulk-training-sessions", "legacy-achievements", profileId, userId],
    enabled: !!profileId && !!userId,
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const check = () => assertCurrentAuthIdentity(revision, signal, userId ?? null);
      check();
      if (!profileId || !userId) throw new Error("Private workout history is not ready");
      const rows = await readAllByKey(
        async (cursor) => {
          check();
          let request = supabase
            .from("bulk_workouts")
            .select("day,payload")
            .eq("bulk_profile_id", profileId)
            .order("day")
            .limit(QUERY_PAGE_SIZE);
          if (cursor) request = request.gt("day", cursor);
          const result = await request.abortSignal(signal);
          check();
          return result;
        },
        (row) => row.day,
      );
      check();
      return {
        workouts: Object.fromEntries(
          rows.map((row) => [row.day, row.payload as unknown as Workout]),
        ),
      };
    },
    retry: shouldRetryRead,
    retryDelay: readRetryDelay,
  });
};
