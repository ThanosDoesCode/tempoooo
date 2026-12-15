import {
  infiniteQueryOptions,
  onlineManager,
  useInfiniteQuery,
  useQueryClient,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { accountQueryFn, captureAuthIdentity, useAuth } from "./auth";
import { useChallengeInvitations } from "./challenge-invitations";
import { readAccountNotificationPage } from "./privileged-rpcs.functions";
import { errorStatus } from "./network-errors";
import { accountNotificationHistoryEnabled } from "./account-notification-history-feature";
import {
  NOTIFICATION_PAGE_SIZE,
  parseNotificationPage,
  type NotificationCursor,
  type NotificationPage,
} from "./account-notification-page.ts";
import {
  notificationHistoryKey,
  refreshNotificationHistory,
  type NotificationHistory,
} from "./account-notification-history-cache.ts";

const subscribeOnline = (change: () => void) => onlineManager.subscribe(change);
const isOnline = () => onlineManager.isOnline();

function denied(error: unknown) {
  const status = errorStatus(error);
  const message =
    error && typeof error === "object" && "message" in error ? String(error.message) : "";
  return (
    status === 401 ||
    status === 403 ||
    /^(Unauthorized:|The notification or account request was cancelled because your account changed\.|Invalid notification inbox caller)/.test(
      message,
    )
  );
}

export const notificationHistoryOptions = (userId: string | undefined) => {
  const visit = captureAuthIdentity();
  const queryKey = [...notificationHistoryKey(userId), NOTIFICATION_PAGE_SIZE, visit] as const;
  return infiniteQueryOptions<
    NotificationPage,
    Error,
    NotificationHistory,
    typeof queryKey,
    NotificationCursor | null
  >({
    queryKey,
    enabled: accountNotificationHistoryEnabled && !!userId,
    initialPageParam: null as NotificationCursor | null,
    queryFn: accountQueryFn(
      userId,
      async (
        {
          signal,
          client,
          pageParam,
        }: QueryFunctionContext<typeof queryKey, NotificationCursor | null>,
        check,
      ) => {
        if (!userId || !accountNotificationHistoryEnabled)
          throw new Error("Notification history unavailable");
        try {
          const response = await readAccountNotificationPage({
            data: { expectedUserId: userId, pageSize: NOTIFICATION_PAGE_SIZE, cursor: pageParam },
            signal,
          });
          check();
          return parseNotificationPage(response, userId, NOTIFICATION_PAGE_SIZE, pageParam);
        } catch (error) {
          check();
          if (denied(error))
            client
              .getQueryCache()
              .find({ queryKey, exact: true })
              ?.setData(undefined, { manual: true, updatedAt: 0 });
          throw error;
        }
      },
    ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 30_000,
    gcTime: 10 * 60_000,
    // Preserve loaded pages on a later-page failure. An explicit retry starts at that cursor.
    retry: false,
    // Automatic refresh for page one remains cheap. Multi-page history refresh is explicit
    // and resets to page one instead of silently refetching every loaded page.
    refetchOnMount: (query) => (query.state.data?.pages.length ?? 0) <= 1,
    refetchOnWindowFocus: (query) => (query.state.data?.pages.length ?? 0) <= 1,
    refetchOnReconnect: (query) => (query.state.data?.pages.length ?? 0) <= 1,
  });
};

export function usePaginatedNotificationInbox() {
  const { user, ready } = useAuth();
  const visit = captureAuthIdentity();
  const client = useQueryClient();
  const options = notificationHistoryOptions(ready ? user?.id : undefined);
  const query = useInfiniteQuery(options);
  const invitations = useChallengeInvitations();
  const online = useSyncExternalStore(subscribeOnline, isOnline, () => true);
  const [resetVisit, setResetVisit] = useState<number>();
  const current = () => captureAuthIdentity() === visit;
  const canLoadMore = () => {
    const state = client.getQueryState(options.queryKey);
    return state?.fetchStatus === "idle" && (!state.isInvalidated || query.isFetchNextPageError);
  };
  const offline = !online || query.fetchStatus === "paused";
  const history = query.isPlaceholderData || denied(query.error) ? undefined : query.data;
  const pageCount = history?.pages.length ?? 0;
  const previous = useRef({ visit, pageCount });
  useEffect(() => {
    if (previous.current.visit === visit && previous.current.pageCount > 1 && pageCount === 1)
      setResetVisit(visit);
    if (pageCount > 1) setResetVisit(undefined);
    previous.current = { visit, pageCount };
  }, [visit, pageCount]);
  // TanStack timestamps the whole chain, so loading an older page would renew page one's proof.
  // Only a lone first page can be verified. A longer chain is last-loaded history.
  const unverified = pageCount > 1 || query.isStale;
  const source = history?.pages.flatMap((page) => page.items);
  const events = source ? [...new Map(source.map((row) => [row.id, row])).values()] : undefined;
  const refresh = async () => {
    const entry = client.getQueryCache().find({ queryKey: options.queryKey });
    if (!current() || !onlineManager.isOnline() || entry?.state.fetchStatus !== "idle") return;
    // The observer publishes a failure. Loaded pages remain readable.
    await refreshNotificationHistory(entry).catch(() => {});
  };
  const loadMore = () => {
    if (current() && onlineManager.isOnline() && query.hasNextPage && canLoadMore())
      void query.fetchNextPage({ cancelRefetch: false });
  };
  return {
    events: {
      data: events,
      isLoading: query.isPending && !offline,
      isError: query.isError && (!history || !query.isFetchNextPageError),
      refetch: refresh,
    },
    invitations,
    pagination: {
      offline,
      stale: !!history && (unverified || query.isFetching || offline),
      verified: query.isSuccess && query.fetchStatus === "idle" && online && !unverified,
      hasMore: query.hasNextPage,
      loadingMore: query.isFetchingNextPage,
      laterFailure: query.isFetchNextPageError && !!history,
      canLoad: online && canLoadMore(),
      canRefresh: online && query.fetchStatus === "idle",
      reset: resetVisit === visit,
      loadMore,
    },
  };
}
