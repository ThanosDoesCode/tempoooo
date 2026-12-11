import {
  CancelledError,
  infiniteQueryOptions,
  queryOptions,
  onlineManager,
  type QueryClient,
} from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { communityFeedEnabled, communityRunRideEnabled } from "./community-features";
import { communityFeedKey, communityLeaderboardGuard } from "./community-query";

export type CommunityWorkoutEvent = {
  id: string;
  actor_user_id: string;
  username: string | null;
  event_type: "workout";
  activity_date: string;
  occurred_at: string;
  published_at: string;
  duration_seconds: number;
  flame_count: number;
  has_flame: boolean;
};
export type CommunityRunRideEvent = Omit<
  CommunityWorkoutEvent,
  "event_type" | "occurred_at" | "duration_seconds"
> & {
  event_type: "run" | "ride";
  occurred_at: null;
  duration_seconds: number | null;
  distance_km: number;
  pace_seconds_per_km: number | null;
  speed_kmh: number | null;
};
export type CommunityFeedEvent = CommunityWorkoutEvent | CommunityRunRideEvent;
export type CommunityFeedCursor = { published_at: string; id: string };
export type CommunityFeedPage = {
  events: CommunityFeedEvent[];
  next_cursor: CommunityFeedCursor | null;
};
type FeedArgs = { _limit: 20; _before_published_at?: string; _before_id?: string };
type FlameArgs = { _event: string; _enabled: boolean };
// Narrow boundary for the reviewed, not-yet-enabled schema; generated types stay untouched.
const rpc = supabase.rpc.bind(supabase) as unknown as (
  name:
    "list_community_activity_events" | "list_community_activity_events_v2" | "set_community_flame",
  args: FeedArgs | FlameArgs,
) => { abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: unknown }> };
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const uuid = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const instant = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(v) &&
  Number.isFinite(Date.parse(v));
const integer = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const invalid = () => new Error("Activity could not be verified. Refresh to try again.");
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
export function parseCommunityFeed(value: unknown, mixed = false): CommunityFeedPage {
  const page = object(value);
  if (!Array.isArray(page["events"]) || page["events"].length > 20) throw invalid();
  const events = page["events"].map((value): CommunityFeedEvent => {
    const e = object(value);
    if (
      !uuid(e["id"]) ||
      !uuid(e["actor_user_id"]) ||
      !(
        e["username"] === null ||
        (typeof e["username"] === "string" && /^[a-z0-9_]{3,20}$/i.test(e["username"]))
      ) ||
      !(
        e["event_type"] === "workout" ||
        (mixed && (e["event_type"] === "run" || e["event_type"] === "ride"))
      ) ||
      typeof e["activity_date"] !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(e["activity_date"]) ||
      !Number.isFinite(Date.parse(e["activity_date"])) ||
      new Date(e["activity_date"]).toISOString().slice(0, 10) !== e["activity_date"] ||
      (e["event_type"] === "workout" ? !instant(e["occurred_at"]) : e["occurred_at"] !== null) ||
      !instant(e["published_at"]) ||
      (e["event_type"] === "workout"
        ? !integer(e["duration_seconds"])
        : !(
            e["duration_seconds"] === null ||
            (integer(e["duration_seconds"]) && e["duration_seconds"] > 0)
          )) ||
      !integer(e["flame_count"]) ||
      typeof e["has_flame"] !== "boolean"
    )
      throw invalid();
    // Explicit allowlist: no private source payload enters either cache version.
    const common = {
      id: e["id"],
      actor_user_id: e["actor_user_id"],
      username: e["username"],
      activity_date: e["activity_date"],
      published_at: e["published_at"],
      flame_count: e["flame_count"],
      has_flame: e["has_flame"],
    };
    if (e["event_type"] === "workout")
      return {
        ...common,
        event_type: "workout",
        occurred_at: e["occurred_at"] as string,
        duration_seconds: e["duration_seconds"] as number,
      };
    if (
      !positive(e["distance_km"]) ||
      e["distance_km"] > 1000 ||
      !(e["pace_seconds_per_km"] === null || positive(e["pace_seconds_per_km"])) ||
      !(e["speed_kmh"] === null || positive(e["speed_kmh"])) ||
      (e["event_type"] === "run" && e["speed_kmh"] !== null) ||
      (e["event_type"] === "ride" && e["pace_seconds_per_km"] !== null) ||
      (e["duration_seconds"] === null &&
        (e["speed_kmh"] !== null || e["pace_seconds_per_km"] !== null))
    )
      throw invalid();
    return {
      ...common,
      event_type: e["event_type"] as "run" | "ride",
      occurred_at: null,
      duration_seconds: e["duration_seconds"] as number | null,
      distance_km: e["distance_km"],
      pace_seconds_per_km: e["pace_seconds_per_km"] as number | null,
      speed_kmh: e["speed_kmh"] as number | null,
    };
  });
  let next: CommunityFeedCursor | null = null;
  if (page["next_cursor"] !== null) {
    const c = object(page["next_cursor"]),
      last = events.at(-1);
    if (
      !last ||
      !instant(c["published_at"]) ||
      c["published_at"] !== last.published_at ||
      c["id"] !== last.id
    )
      throw invalid();
    next = { published_at: last.published_at, id: last.id };
  }
  return { events, next_cursor: next };
}
export function communityFeedEvents(pages: CommunityFeedPage[]) {
  const seen = new Set<string>();
  return pages.flatMap((p) =>
    p.events.filter((e) => {
      if (seen.has(e["id"])) return false;
      seen.add(e["id"]);
      return true;
    }),
  );
}
/** Remove protected payload even when React Query would normally retain data on refetch failure. */
export function forgetCommunityFeed(client: QueryClient, userId: string) {
  for (const q of client.getQueryCache().findAll({ queryKey: communityFeedKey(userId) }))
    q.setState({ data: undefined, dataUpdatedAt: 0 });
}
type FeedFence = { revision: number; locked: boolean; reading: boolean; event: string | null };
const fences = new WeakMap<QueryClient, Map<string, FeedFence>>();
function feedFence(client: QueryClient, userId: string) {
  let accounts = fences.get(client);
  if (!accounts) fences.set(client, (accounts = new Map()));
  let state = accounts.get(userId);
  if (!state)
    accounts.set(userId, (state = { revision: 0, locked: false, reading: true, event: null }));
  return state;
}
const mutationKey = (userId: string) => ["community", userId, "feed-mutation"] as const;
export const communityFeedMutationOptions = (userId: string) =>
  queryOptions({
    queryKey: mutationKey(userId),
    initialData: false,
    enabled: false,
    queryFn: () => false,
  });
/** Cancel without reverting old snapshots, then reset observers and paused retryers. */
export async function clearCommunityFeedReads(client: QueryClient, userId: string) {
  const filter = { queryKey: communityFeedKey(userId) };
  await client.cancelQueries(filter, { silent: true, revert: false });
  for (const q of client.getQueryCache().findAll(filter)) q.reset();
}
export function communityFeedBlocked(
  state: {
    fetchStatus: string;
    isPending: boolean;
    isError: boolean;
    isFetchingNextPage?: boolean;
  },
  online: boolean,
) {
  return (
    !online ||
    state.fetchStatus === "paused" ||
    (state.fetchStatus === "fetching" && !state.isFetchingNextPage) ||
    state.isPending ||
    state.isError
  );
}
export function communityFeedOptions(
  client: QueryClient,
  userId: string | undefined,
  privacyPending = false,
) {
  return infiniteQueryOptions({
    queryKey: communityRunRideEnabled
      ? [...communityFeedKey(userId), "v2"]
      : communityFeedKey(userId),
    enabled:
      communityFeedEnabled && !!userId && !privacyPending && !feedFence(client, userId).locked,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    initialPageParam: null as CommunityFeedCursor | null,
    queryFn: async ({ signal, pageParam }): Promise<CommunityFeedPage> => {
      if (!communityFeedEnabled) throw new Error("Friends activity is not available yet.");
      if (!userId) throw new Error("Sign in to see friends’ activity.");
      const identity = communityLeaderboardGuard(client, userId, signal);
      const state = feedFence(client, userId),
        revision = state.revision;
      const check = () => {
        identity();
        if (!state.reading || state.revision !== revision) throw new CancelledError();
      };
      check();
      try {
        const { data, error } = await rpc(
          communityRunRideEnabled
            ? "list_community_activity_events_v2"
            : "list_community_activity_events",
          {
            _limit: 20,
            ...(pageParam
              ? { _before_published_at: pageParam.published_at, _before_id: pageParam.id }
              : {}),
          },
        ).abortSignal(signal);
        check();
        if (error) throw error;
        return parseCommunityFeed(data, communityRunRideEnabled);
      } catch (error) {
        check();
        forgetCommunityFeed(client, userId);
        throw error;
      }
    },
    getNextPageParam: (last, pages, cursor) => {
      const next = last.next_cursor;
      if (
        !next ||
        (next.id === cursor?.id && next.published_at === cursor.published_at) ||
        pages
          .slice(0, -1)
          .some(
            (p) =>
              p.next_cursor?.id === next.id && p.next_cursor.published_at === next.published_at,
          )
      )
        return undefined;
      return next;
    },
  });
}
export async function setCommunityFlame(
  client: QueryClient,
  userId: string,
  eventId: string,
  enabled: boolean,
) {
  if (!communityFeedEnabled) throw new Error("Friends activity is not available yet.");
  if (!onlineManager.isOnline()) throw new Error("Reconnect before reacting.");
  const controller = new AbortController();
  const check = communityLeaderboardGuard(client, userId, controller.signal);
  if (!uuid(eventId)) throw invalid();
  const state = feedFence(client, userId);
  if (state.locked) {
    if (state.event === eventId) return;
    throw new Error("Please wait for the current reaction to finish.");
  }
  state.locked = true;
  state.reading = false;
  state.event = eventId;
  state.revision++;
  client.setQueryData(mutationKey(userId), true);
  try {
    await clearCommunityFeedReads(client, userId);
    check();
    const { data, error } = await rpc("set_community_flame", {
      _event: eventId,
      _enabled: enabled,
    }).abortSignal(controller.signal);
    check();
    if (error) throw error;
    if (data !== enabled) throw invalid();
    // Stay closed while cancelling reads that focus/mount/manual refetch attempted
    // during the write. Only a new post-acknowledgement generation may read.
    state.revision++;
    await clearCommunityFeedReads(client, userId);
    check();
    state.reading = true;
    // Explicit fetch, including with no active observer: never join a pre-write retryer.
    await client.fetchInfiniteQuery(communityFeedOptions(client, userId));
    check();
  } catch (error) {
    check();
    state.reading = false;
    state.revision++;
    await clearCommunityFeedReads(client, userId);
    check();
    await client.invalidateQueries({
      queryKey: communityRunRideEnabled
        ? [...communityFeedKey(userId), "v2"]
        : communityFeedKey(userId),
      refetchType: "none",
    });
    throw error;
  } finally {
    state.locked = false;
    state.reading = true;
    state.event = null;
    client.setQueryData(mutationKey(userId), false);
  }
}
export function communityPublicationTime(value: string, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}
export function communityActivityDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(value + "T12:00:00Z"));
}
export function communityWorkoutDuration(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function communityEventTitle(event: CommunityFeedEvent) {
  return event.event_type === "workout"
    ? "Completed a workout"
    : event.event_type === "run"
      ? "Logged a run"
      : "Logged a ride";
}
export function communityEventMetrics(event: CommunityFeedEvent) {
  if (event.event_type === "workout") return communityWorkoutDuration(event.duration_seconds);
  const distance = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }).format(
    event.distance_km,
  );
  const duration =
    event.duration_seconds === null
      ? "Time not recorded"
      : communityWorkoutDuration(event.duration_seconds);
  let metric: string;
  if (event.event_type === "run") {
    const seconds =
      event.pace_seconds_per_km === null ? null : Math.round(event.pace_seconds_per_km);
    metric =
      seconds === null
        ? "Pace unavailable"
        : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} min/km`;
  } else
    metric = event.speed_kmh === null ? "Speed unavailable" : `${event.speed_kmh.toFixed(1)} km/h`;
  return `${distance} km · ${duration} · ${metric}`;
}
