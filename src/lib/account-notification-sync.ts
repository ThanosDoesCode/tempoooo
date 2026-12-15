import type { QueryClient } from "@tanstack/react-query";
import { accountBadgeKey } from "./account-notification-badge.ts";
import {
  notificationHistoryKey,
  prepareNotificationHistoryRefresh,
} from "./account-notification-history-cache.ts";
import { refreshSourceReaders, type captureSourceScope } from "./source-sync.ts";

/** Reconcile projections after a committed write without changing its outcome. */
export async function refreshAcknowledgedNotifications(
  client: QueryClient,
  scope: ReturnType<typeof captureSourceScope>,
  invitationsChanged = false,
) {
  const { userId } = scope;
  if (!userId || !scope.isCurrent()) return false;
  try {
    // An in-flight read might predate the acknowledgement even if this badge has never loaded.
    await Promise.all([
      client.cancelQueries({ queryKey: accountBadgeKey(userId) }),
      prepareNotificationHistoryRefresh(
        client,
        { queryKey: notificationHistoryKey(userId) },
        scope.isCurrent,
      ),
    ]);
    const keys = invitationsChanged
      ? [
          ["account-notifications", userId],
          ["challenge-invitations", "mine", userId],
        ]
      : [["account-notifications", userId]];
    return await refreshSourceReaders(client, keys, scope);
  } catch {
    return false;
  }
}
