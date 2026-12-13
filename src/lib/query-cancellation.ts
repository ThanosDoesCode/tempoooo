import {
  isCancelledError,
  notifyManager,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";

const USER_SCOPED_QUERY_ROOTS = new Set([
  "authenticated-user",
  "account-profile",
  "bulk-memberships",
  "bulk-admin",
  "goal-discovery",
  "bulk-exercise-library",
  "bulk-training-plan-templates",
  "bulk-training-plan",
  "bulk-training-plans",
  "bulk-training-plan-detail",
  "bulk-training-session",
  "bulk-training-sessions",
  "bulk-progression",
  "bulk-personal-records",
  "bulk-muscle-coverage",
  "bulk-meal-presets",
  "bulk-nutrition-day",
  "bulk-weight-entries",
  "bulk-progress-summary",
  "bulk-weekly-recommendation",
  "bulk-progress-photos",
  "bulk-today",
  "goal-settings-dashboard",
  "workout-templates",
  "workout-template",
  "planned-activities",
  "admin-diagnostics",
  "challenge",
  "challenge-members",
  "challenge-activities",
  "challenge-activity",
  "challenge-travel-pauses",
  "challenge-weeks",
  "challenge-payments",
  "challenge-invitations",
  "challenge-outgoing-invitation",
  "challenge-week-targets",
  "challenge-adjustments",
  "account-notifications",
  "notification-settings",
  "community",
  "streak",
  "streak-frozen",
  "streak-run-legs",
]);

export function isExpectedQueryCancellation(error: unknown): boolean {
  return isCancelledError(error);
}

export function authenticatedUserChanged(
  previousUserId: string | null | undefined,
  nextUserId: string | null,
): boolean {
  return previousUserId !== undefined && previousUserId !== nextUserId;
}

function isUserScopedQuery(query: Query): boolean {
  const root = query.queryKey[0];
  return typeof root === "string" && USER_SCOPED_QUERY_ROOTS.has(root);
}

export function resetUserScopedQueries(queryClient: QueryClient): void {
  const cache = queryClient.getQueryCache();
  notifyManager.batch(() => {
    for (const query of cache.findAll({ predicate: isUserScopedQuery })) {
      // Removal alone does not clear an observer's last result. reset() cancels the
      // transport and publishes the empty state without QueryClient's active refetch.
      if (query.getObserversCount()) query.reset();
      else cache.remove(query);
    }
  });
}

export async function recoverChallengeRoute(
  navigate: (options: { to: "/challenge"; replace: true }) => Promise<unknown>,
  invalidate: () => Promise<unknown>,
): Promise<void> {
  await navigate({ to: "/challenge", replace: true });
  await invalidate();
}
