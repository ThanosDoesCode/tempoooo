import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { captureAccountDraftGuard } from "./browser-data.ts";
import { preferredBulkMembership, type BulkModeMembership } from "./bulk-mode.ts";
import { mondayOf } from "./goal-metrics.ts";
import type { PlannedActivity } from "./planner.ts";
import {
  bulkNutritionProgressKey,
  bulkTodayKey,
  plannerKey,
  streakFrozenKey,
  streakKey,
  streakRunLegsKey,
} from "./source-query-keys.ts";
import type { StreakThisWeek } from "./streak-model.ts";
import { refreshWorkoutCompletion } from "./workout-completion-sync.ts";

export function captureSourceScope(client: QueryClient, expectedUser?: string) {
  const account = () => client.getQueryData<{ id: string }>(["authenticated-user"])?.id;
  const userId = expectedUser ?? account();
  const sameVisit = captureAccountDraftGuard();
  return {
    userId,
    isCurrent: () => sameVisit() && (!userId || !account() || account() === userId),
  };
}

export function cachedSourceKeys(client: QueryClient, prefixes: readonly QueryKey[]) {
  return prefixes.filter((queryKey) => client.getQueryCache().findAll({ queryKey }).length > 0);
}

export function activePlannerProfile(client: QueryClient, userId: string | undefined) {
  const memberships = client.getQueryData<BulkModeMembership[]>(["bulk-memberships", userId]);
  const preferred = preferredBulkMembership(memberships);
  return preferred?.is_public ? preferred.bulk_profile_id : null;
}

/** Older normalized source links can exist under a different saved profile. Use the existing
 * projections to find them. A completed activity is intentionally absent from Upcoming, so a
 * deletion also stales Upcoming for the current writable Planner profile.
 */
export function plannerActivitySourceKeys(
  client: QueryClient,
  userId: string | undefined,
  activityId: string,
  deleted: boolean,
): QueryKey[] {
  if (!userId) return [];
  const preferredProfile = activePlannerProfile(client, userId);
  const [plannerRoot] = plannerKey(null);
  const linkedProfiles = new Set<string>();
  const matched: QueryKey[] = [];
  for (const [key, data] of client.getQueriesData<PlannedActivity | PlannedActivity[] | null>({
    queryKey: [plannerRoot],
  })) {
    const [, profile, view] = key;
    if (typeof profile !== "string" || (view !== "range" && view !== "item")) continue;
    const items = Array.isArray(data) ? data : data ? [data] : [];
    if (items.some((item) => item.challengeActivityId === activityId)) {
      linkedProfiles.add(profile);
      matched.push(key);
    } else if (profile === preferredProfile && client.getQueryState(key)?.fetchStatus !== "idle") {
      // The in-flight read could still be carrying the old projection from before the write.
      matched.push(key);
    }
  }
  if (deleted) {
    if (preferredProfile) linkedProfiles.add(preferredProfile);
    for (const profile of linkedProfiles) matched.push([...plannerKey(profile), "upcoming"]);
  }
  return matched;
}

/** Legacy completed workout summaries appear only in the bounded Today week-to-date snapshot. */
export function legacyWorkoutTodayKeys(client: QueryClient, profileId: string, dates: string[]) {
  return client
    .getQueryCache()
    .findAll({ queryKey: bulkTodayKey(profileId) })
    .map((query) => query.queryKey)
    .filter((key) => {
      const today = key[2];
      return (
        typeof today === "string" && dates.some((date) => date >= mondayOf(today) && date <= today)
      );
    });
}

export function nutritionProgressKeysForDay(client: QueryClient, profileId: string, day: string) {
  return client
    .getQueryCache()
    .findAll({ queryKey: bulkNutritionProgressKey(profileId) })
    .map((query) => query.queryKey)
    .filter(
      ([, , , from, to]) =>
        (from === null || (typeof from === "string" && from <= day)) &&
        typeof to === "string" &&
        to >= day,
    );
}

type SourceScope = ReturnType<typeof captureSourceScope>;

/** A read failure never changes the outcome of an acknowledged source mutation. */
export async function refreshSourceReaders(
  client: QueryClient,
  keys: readonly QueryKey[],
  scope: SourceScope,
) {
  if (!keys.length || !scope.isCurrent()) return;
  // A pending first fetch has no data to revert to and invalidateQueries alone would reuse it.
  try {
    await Promise.allSettled(
      keys.map((queryKey) =>
        client.cancelQueries({
          queryKey,
          fetchStatus: "fetching",
          predicate: (query) => query.state.data === undefined,
        }),
      ),
    );
    return await refreshWorkoutCompletion(client, keys, scope.isCurrent);
  } catch {
    return false;
  }
}

type PendingRunRead = { scope: SourceScope; queued?: Promise<boolean | undefined> };
const pendingRunReads = new WeakMap<QueryClient, PendingRunRead>();

export async function refreshRunStreak(client: QueryClient, scope: SourceScope) {
  const { userId } = scope;
  if (!userId || !scope.isCurrent()) return;
  const previous = pendingRunReads.get(client);
  if (previous?.queued && previous.scope.userId === userId && previous.scope.isCurrent()) {
    return previous.queued;
  }

  const pending: PendingRunRead = { scope };
  pendingRunReads.set(client, pending);
  // Coalesce writes acknowledged together. A later write needs a recompute started after it.
  pending.queued = Promise.resolve().then(() => {
    delete pending.queued;
    return refreshSourceReaders(client, [streakKey(userId)], scope);
  });
  return pending.queued;
}

/** Capture at recompute start. A bounded wait can return before the RPC succeeds. */
export function captureRunStreakDependencies(client: QueryClient, userId: string | null) {
  const pending = pendingRunReads.get(client);
  if (!pending || pending.scope.userId !== userId || !pending.scope.isCurrent()) return;

  return (week: StreakThisWeek | null) => {
    if (pendingRunReads.get(client) !== pending || !pending.scope.isCurrent()) return;
    pendingRunReads.delete(client);
    if (!week) return;

    const keys: QueryKey[] = [];
    if (week.rings.some((ring) => ring.key === "run" && ring.active)) {
      keys.push([...streakRunLegsKey(userId), week.weekStart]);
    }
    if (week.rings.some((ring) => ring.key !== "run" && ring.active)) {
      keys.push([...streakFrozenKey(userId), week.weekStart]);
    }
    void refreshSourceReaders(client, keys, pending.scope);
  };
}
