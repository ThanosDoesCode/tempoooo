import {
  onlineManager,
  skipToken,
  timeoutManager,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { errorStatus, isNetworkError } from "./network-errors.ts";

export const workoutCompletionKey = (sessionId: string) =>
  ["bulk-training-session", "completion", sessionId] as const;

export type WorkoutCompletion =
  | { phase: "pending" | "uncertain" | "rejected" | "discarding" | "discarded" }
  | { phase: "saved"; refresh: "refreshing" | "failed" | "ready" };

export const readWorkoutCompletion = (client: QueryClient, sessionId: string) =>
  client.getQueryData<WorkoutCompletion>(workoutCompletionKey(sessionId));

export function publishWorkoutCompletion(
  client: QueryClient,
  sessionId: string,
  state: WorkoutCompletion,
) {
  const queryKey = workoutCompletionKey(sessionId);
  // There is no query function. Keep an acquired boundary through inactive periods;
  // the existing account-change reset removes it along with other workout data.
  client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey, queryFn: skipToken, gcTime: Infinity }));
  return client.setQueryData<WorkoutCompletion>(queryKey, state);
}

export function observeWorkoutCompletion(
  client: QueryClient,
  sessionId: string,
  onChange: () => void,
) {
  return client.getQueryCache().subscribe(({ query }) => {
    const [root, action, id] = query.queryKey;
    if (root === "bulk-training-session" && action === "completion" && id === sessionId) onChange();
  });
}

export function workoutCompletionUnconfirmed(error: unknown) {
  const status = errorStatus(error);
  if (status != null && status >= 400 && status < 500) return status === 408;
  const message =
    error && typeof error === "object" && "message" in error ? String(error.message) : "";
  return (
    isNetworkError(error) ||
    (status != null && status >= 500) ||
    /timed?\s*out|timeout|connection|abort/i.test(message)
  );
}

const refreshDeadlineMs = 8_000;

/** Refresh existing readers without extending the lifetime of an acknowledged write. */
export async function refreshWorkoutCompletion(
  client: QueryClient,
  keys: readonly QueryKey[],
  isCurrent: () => boolean,
): Promise<boolean> {
  if (!isCurrent()) return false;
  const cache = client.getQueryCache();
  const canRefresh = () =>
    isCurrent() &&
    onlineManager.isOnline() &&
    !keys.some(
      (queryKey) => cache.findAll({ queryKey, type: "active", fetchStatus: "paused" }).length,
    );
  let unavailable = () => {};
  const blocked = new Promise<false>((resolve) => {
    unavailable = () => resolve(false);
  });
  const inspect = () => {
    if (!canRefresh()) unavailable();
  };
  const stopOnline = onlineManager.subscribe(inspect);
  const stopCache = cache.subscribe(inspect);
  const timeout = timeoutManager.setTimeout(unavailable, refreshDeadlineMs);
  try {
    const refresh = async () => {
      if (!isCurrent()) return false;
      const refetchType = canRefresh() ? "active" : "none";
      await Promise.all(
        keys.map((queryKey) =>
          client.invalidateQueries({ queryKey, refetchType }, { throwOnError: true }),
        ),
      );
      return refetchType === "active" && canRefresh();
    };
    return await Promise.race([refresh(), blocked]);
  } catch {
    return false;
  } finally {
    stopOnline();
    stopCache();
    timeoutManager.clearTimeout(timeout);
  }
}
