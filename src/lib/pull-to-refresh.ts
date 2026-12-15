import { notifyManager, onlineManager, type QueryClient } from "@tanstack/react-query";
import {
  isNotificationHistoryKey,
  refreshNotificationHistory,
} from "./account-notification-history-cache.ts";
import { StartupTimeoutError, withStartupDeadline } from "./startup.ts";

export const PULL_REFRESH_THRESHOLD = 72;
export const PULL_REFRESH_HOLD_DISTANCE = 52;
export const PULL_REFRESH_MAX_DISTANCE = 112;
export const PULL_REFRESH_DEADLINE_MS = 8_000;

export type PullRefreshOutcome =
  "refreshed" | "failed" | "offline" | "paused" | "pending" | "skipped" | "obsolete";

/** Revalidate the mounted reads once. Closing the gesture does not cancel their transport. */
export async function refreshActiveContent(
  client: QueryClient,
  isCurrent: () => boolean,
  signal: AbortSignal,
  refreshSnapshot?: () => Promise<boolean>,
): Promise<PullRefreshOutcome> {
  const cache = client.getQueryCache();
  const reads = new Map(
    cache
      .findAll({ type: "active", predicate: (query) => !query.isStatic() })
      .map((query) => [query, query.state.dataUpdateCount]),
  );
  const blocked = () => {
    if (signal.aborted || !isCurrent()) return "obsolete";
    if (!onlineManager.isOnline()) return "offline";
    if ([...reads.keys()].some((query) => query.state.fetchStatus === "paused")) return "paused";
    return undefined;
  };
  let inspect = () => {};
  const interrupted = new Promise<PullRefreshOutcome>((resolve) => {
    inspect = () => {
      const state = blocked();
      if (state) resolve(state);
    };
  });
  const unsubscribeCache = cache.subscribe(inspect);
  const unsubscribeOnline = onlineManager.subscribe(inspect);
  signal.addEventListener("abort", inspect);
  try {
    const initial = blocked();
    if (initial === "obsolete") return "obsolete";
    const snapshot = !initial && refreshSnapshot ? refreshSnapshot() : false;
    const refresh = async (): Promise<PullRefreshOutcome> => {
      const history = [...reads.keys()].filter((query) => isNotificationHistoryKey(query.queryKey));
      if (!initial && history.length) {
        // Joining an older-page read would report a refresh without reading page one.
        await client.cancelQueries({ predicate: (query) => history.includes(query) });
        if (signal.aborted || !isCurrent()) return "obsolete";
      }
      const [, loadedSnapshot] = await Promise.all([
        // refetchQueries can resolve early for paused reads. Observe each actual promise,
        // with rejection handlers attached even when the gesture ends before reconnect.
        notifyManager.batch(() =>
          Promise.all(
            [...reads.keys()].map((query) =>
              history.includes(query)
                ? refreshNotificationHistory(query)
                : query.fetch(undefined, { cancelRefetch: false }),
            ),
          ),
        ),
        snapshot,
      ]);
      const state = blocked();
      if (state) return state;
      if (!reads.size && !loadedSnapshot) return "skipped";
      return [...reads].every(
        ([query, count]) =>
          query.state.status === "success" &&
          query.state.data !== undefined &&
          query.state.dataUpdateCount > count,
      )
        ? "refreshed"
        : "failed";
    };
    const refreshing = refresh();
    inspect();
    return await withStartupDeadline(
      Promise.race([refreshing, interrupted]),
      "pull refresh",
      undefined,
      PULL_REFRESH_DEADLINE_MS,
    );
  } catch (error) {
    return blocked() ?? (error instanceof StartupTimeoutError ? "pending" : "failed");
  } finally {
    unsubscribeOnline();
    unsubscribeCache();
    signal.removeEventListener("abort", inspect);
  }
}

export function pullGesture(
  start: { x: number; y: number },
  current: { x: number; y: number },
  scrollY: number,
) {
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  if (scrollY > 0 || dy <= 12) return { distance: 0, cancelled: false, ready: false };
  if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10)
    return { distance: 0, cancelled: true, ready: false };
  const pull = dy - 12;
  const distance = Math.min(
    PULL_REFRESH_MAX_DISTANCE,
    PULL_REFRESH_MAX_DISTANCE * (1 - Math.exp(-pull / 130)),
  );
  return { distance, cancelled: false, ready: distance >= PULL_REFRESH_THRESHOLD };
}
