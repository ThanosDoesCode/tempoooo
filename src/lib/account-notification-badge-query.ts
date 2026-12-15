import { onlineManager, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryFunctionContext } from "@tanstack/react-query";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { accountQueryFn, captureAuthIdentity, useAuth } from "./auth";
import { readAccountNotificationBadge } from "./privileged-rpcs.functions";
import { errorStatus, readRetryDelay, shouldRetryRead } from "./network-errors";
import {
  accountBadgeKey,
  badgeClock,
  badgeRemaining,
  badgeSnapshot,
  watchBadgeExpiry,
  type BadgeSnapshot,
} from "./account-notification-badge";

import { accountNotificationBadgeEnabled } from "./account-notification-badge-feature";

export { accountNotificationBadgeEnabled };

// Proof identity survives observer changes and TanStack's cancellation revert.
// The sets do not retain discarded proofs or persist account data.
const invalidatedProofs = new WeakSet<BadgeSnapshot>();
const expiredProofs = new WeakSet<BadgeSnapshot>();

function authorizationFailure(error: unknown) {
  const status = errorStatus(error);
  const message =
    error && typeof error === "object" && "message" in error ? String(error.message) : "";
  return (
    status === 401 ||
    status === 403 ||
    /^(Unauthorized:|The notification or account request was cancelled because your account changed\.|Invalid notification badge caller)/.test(
      message,
    )
  );
}

export const accountBadgeOptions = (userId: string | undefined) => {
  const visit = captureAuthIdentity();
  // An observer can see A → B → A batched into one render. A reset on the old
  // key alone does not start a new fetch when the returned account ID is the same.
  const queryKey = [...accountBadgeKey(userId), visit] as const;
  return queryOptions({
    queryKey,
    enabled: accountNotificationBadgeEnabled && !!userId,
    queryFn: accountQueryFn(
      userId,
      async ({ signal, client }: QueryFunctionContext<typeof queryKey>, check) => {
        if (!accountNotificationBadgeEnabled || !userId)
          throw new Error("Notification badge unavailable");
        const started = badgeClock();
        try {
          const response = await readAccountNotificationBadge({
            data: { expectedUserId: userId },
            signal,
          });
          check();
          return { ...badgeSnapshot(response, started), visit };
        } catch (error) {
          check();
          if (authorizationFailure(error)) {
            // A manual write clears both the visible data and TanStack's cancellation revert snapshot.
            client
              .getQueryCache()
              .find({ queryKey, exact: true })
              ?.setData(undefined, { manual: true, updatedAt: 0 });
          }
          throw error;
        }
      },
    ),
    staleTime: 30_000,
    gcTime: 10 * 60_000,
    structuralSharing: false,
    retry: (count, error) => !authorizationFailure(error) && shouldRetryRead(count, error),
    retryDelay: readRetryDelay,
    refetchOnReconnect: "always",
  });
};

const subscribeOnline = (change: () => void) => onlineManager.subscribe(change);
const isOnline = () => onlineManager.isOnline();
const browserExpiryRuntime = {
  now: badgeClock,
  setTimer: (fn: () => void, delay: number) => setTimeout(fn, delay),
  clearTimer: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  onWake: (fn: () => void) => {
    window.addEventListener("pageshow", fn);
    window.addEventListener("focus", fn);
    document.addEventListener("visibilitychange", fn);
    return () => {
      window.removeEventListener("pageshow", fn);
      window.removeEventListener("focus", fn);
      document.removeEventListener("visibilitychange", fn);
    };
  },
};

export function useAccountNotificationBadge() {
  const { user, ready } = useAuth();
  const client = useQueryClient();
  const userId = ready ? user?.id : undefined;
  const visit = captureAuthIdentity();
  const options = accountBadgeOptions(userId);
  const query = useQuery(options);
  const cache = client.getQueryCache();
  const entry = cache.find<BadgeSnapshot>({ queryKey: options.queryKey, exact: true });
  const online = useSyncExternalStore(subscribeOnline, isOnline, () => true);
  const { data: snapshot, refetch } = query;
  const invalidated = useSyncExternalStore(
    useCallback(
      (onChange) => {
        const rememberInvalidation = () => {
          if (entry?.state.isInvalidated && entry.state.data)
            invalidatedProofs.add(entry.state.data);
        };
        rememberInvalidation();
        return cache.subscribe((event) => {
          if (event.query !== entry || event.type !== "updated") return;
          rememberInvalidation();
          onChange();
        });
      },
      [cache, entry],
    ),
    () => !!entry?.state.isInvalidated || (!!snapshot && invalidatedProofs.has(snapshot)),
    () => false,
  );
  const elapsed = !!snapshot && badgeRemaining(snapshot) <= 0;
  useEffect(() => {
    if (
      !snapshot ||
      snapshot.visit !== visit ||
      !userId ||
      query.isPlaceholderData ||
      snapshot.expiredAtReceipt ||
      expiredProofs.has(snapshot)
    )
      return;
    const expire = () => {
      if (captureAuthIdentity() !== visit || expiredProofs.has(snapshot)) return;
      expiredProofs.add(snapshot);
      if (entry?.state.data !== snapshot || entry.state.isInvalidated) return;
      entry.invalidate();
      if (onlineManager.isOnline() && entry.state.fetchStatus === "idle")
        void refetch({ cancelRefetch: false });
    };
    if (elapsed) {
      expire();
      return;
    }
    return watchBadgeExpiry(snapshot, expire, browserExpiryRuntime);
  }, [snapshot, userId, visit, entry, refetch, query.isPlaceholderData, elapsed]);

  if (
    !userId ||
    !snapshot ||
    snapshot.visit !== visit ||
    query.isPlaceholderData ||
    authorizationFailure(query.error)
  )
    return { state: "unknown" } as const;
  const stale =
    invalidated ||
    snapshot.expiredAtReceipt ||
    expiredProofs.has(snapshot) ||
    elapsed ||
    !online ||
    query.isError ||
    query.fetchStatus !== "idle";
  return { state: stale ? "stale" : "confirmed", count: snapshot.badge.count } as const;
}
