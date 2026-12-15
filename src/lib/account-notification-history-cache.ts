import type { InfiniteData, Query, QueryClient, QueryFilters } from "@tanstack/react-query";
import type { NotificationPage, NotificationCursor } from "./account-notification-page.ts";

export type NotificationHistory = InfiniteData<NotificationPage, NotificationCursor | null>;

export const notificationHistoryKey = (userId: string | undefined) =>
  ["account-notifications", userId, "inbox-page-v1"] as const;

export const isNotificationHistoryKey = (key: readonly unknown[]) =>
  key[0] === "account-notifications" && key[2] === "inbox-page-v1";

/** A voluntary refresh reads only page one. Loaded pages stay until that read succeeds. */
export const refreshNotificationHistory = (history: Query) =>
  history.fetch(Object.assign({}, history.options, { pages: 1 }), { cancelRefetch: false });

/** After an acknowledged write the loaded pages are obsolete. Keep only a stale first page. */
export async function prepareNotificationHistoryRefresh(
  client: QueryClient,
  target: QueryFilters,
  isCurrent: () => boolean,
) {
  const predicate: NonNullable<QueryFilters["predicate"]> = (query) =>
    isNotificationHistoryKey(query.queryKey) && (target.predicate?.(query) ?? true);
  const filters = { ...target, predicate };
  const existing = client.getQueryCache().findAll(filters);
  if (!existing.length || !isCurrent()) return;
  await client.cancelQueries(filters);
  if (!isCurrent()) return;
  for (const entry of existing) {
    if (client.getQueryCache().get(entry.queryHash) !== entry) continue;
    const history = entry.state.data as NotificationHistory | undefined;
    if (history && history.pages.length > 1)
      client.setQueryData<NotificationHistory>(
        entry.queryKey,
        { pages: history.pages.slice(0, 1), pageParams: [null] },
        { updatedAt: entry.state.dataUpdatedAt },
      );
    entry.invalidate();
  }
}
