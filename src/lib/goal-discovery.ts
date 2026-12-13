import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { readRetryDelay, shouldRetryRead } from "./network-errors";
import { accountQueryFn, assertCurrentAuthIdentity, captureAuthIdentity, useAuth } from "./auth";

const goalDiscoveryKey = (userId?: string) => ["goal-discovery", userId] as const;

export const goalDiscoveryQueryOptions = (userId?: string) =>
  queryOptions({
    queryKey: goalDiscoveryKey(userId),
    enabled: !!userId,
    queryFn: accountQueryFn(userId, async ({ signal }) => {
      const { data, error } = await supabase
        .from("profiles")
        .select("goal_seen_at")
        .eq("id", userId!)
        .abortSignal(signal!)
        .single();
      if (error) throw error;
      return data;
    }),
    staleTime: 5 * 60_000,
    retry: shouldRetryRead,
    retryDelay: readRetryDelay,
  });

export function useGoalDiscovery() {
  const { user } = useAuth();
  return useQuery(goalDiscoveryQueryOptions(user?.id));
}

export function useAcknowledgeGoal() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const userId = user?.id;
  const revision = captureAuthIdentity();
  return useCallback(async () => {
    if (!userId) throw new Error("Not authenticated");
    const check = () => assertCurrentAuthIdentity(revision, undefined, userId);
    check();
    const key = goalDiscoveryKey(userId);
    const seenAt = new Date().toISOString();
    const previous = queryClient.getQueryData<{ goal_seen_at: string | null } | null>(key);
    queryClient.setQueryData(key, { goal_seen_at: seenAt });
    const { error } = await supabase
      .from("profiles")
      .update({ goal_seen_at: seenAt })
      .eq("id", userId);
    check();
    if (error) {
      queryClient.setQueryData(key, previous);
      throw error;
    }
  }, [queryClient, revision, userId]);
}
