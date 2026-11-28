import { isCancelledError, type Query, type QueryClient } from "@tanstack/react-query";

const USER_SCOPED_QUERY_ROOTS = new Set([
  "authenticated-user",
  "account-profile",
  "bulk-memberships",
  "bulk-admin",
  "goal-discovery",
  "bulk-exercise-library",
  "bulk-training-plan-templates",
  "bulk-training-plan",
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

export async function resetUserScopedQueries(queryClient: QueryClient): Promise<void> {
  const filters = { predicate: isUserScopedQuery };
  await queryClient.cancelQueries(filters, { silent: true });
  await queryClient.resetQueries(filters);
}

export async function recoverChallengeRoute(
  navigate: (options: { to: "/challenge"; replace: true }) => Promise<unknown>,
  invalidate: () => Promise<unknown>,
): Promise<void> {
  await navigate({ to: "/challenge", replace: true });
  await invalidate();
}
