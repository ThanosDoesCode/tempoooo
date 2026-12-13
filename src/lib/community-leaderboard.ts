import {
  CancelledError,
  infiniteQueryOptions,
  notifyManager,
  onlineManager,
  type QueryClient,
} from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { accountQueryFn } from "./auth";
import { communityLeaderboardEnabled } from "./community-features";
import { communityLeaderboardGuard, communityLeaderboardKey } from "./community-query";

export type CommunityActivityType = "run" | "ride";
export type CommunityRank = {
  user_id: string;
  username: string | null;
  distance_km: number;
  rank: number;
  position: number;
};
export type CommunitySelfRank = CommunityRank & {
  distance_to_next_rank_km: number | null;
  distance_to_break_tie_km: number | null;
};
export type CommunityRankCursor = { distance_km: number; user_id: string };
export type CommunityLeaderboardPage = {
  activity_type: CommunityActivityType;
  timezone: string;
  week_start: string;
  week_end: string;
  participants: number;
  rows: CommunityRank[];
  self: CommunitySelfRank | null;
  next_cursor: CommunityRankCursor | null;
};
type LeaderboardArgs = {
  _activity_type: CommunityActivityType;
  _timezone: string;
  _limit: 20;
  _after_distance?: number;
  _after_user?: string;
};

// Phase 1 is not live yet. Keep this one RPC boundary typed locally; do not regenerate
// live-schema types or weaken typing of any other Supabase call before deployment.
const leaderboardRpc = supabase.rpc.bind(supabase) as unknown as (
  name: "community_weekly_leaderboard",
  args: LeaderboardArgs,
) => {
  abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: unknown }>;
};

export class CommunityLeaderboardUnavailable extends Error {
  constructor() {
    super("Weekly rankings are not available yet.");
    this.name = "CommunityLeaderboardUnavailable";
  }
}
export function communityTimezone(value?: string): string | null {
  try {
    const zone = value ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!zone) return null;
    return new Intl.DateTimeFormat("en-GB", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const distance = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  Number.isSafeInteger(Math.round(value * 100)) &&
  Math.round(value * 100) / 100 === value;
const positiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const date = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
const invalid = () => new Error("Invalid weekly rankings response");

function rank(value: unknown): CommunityRank {
  const row = object(value);
  if (
    !uuid(row["user_id"]) ||
    !(
      row["username"] === null ||
      (typeof row["username"] === "string" && /^[a-z0-9_]{3,20}$/i.test(row["username"]))
    ) ||
    !distance(row["distance_km"]) ||
    !positiveInteger(row["rank"]) ||
    !positiveInteger(row["position"])
  )
    throw invalid();
  return {
    user_id: row["user_id"],
    username: row["username"],
    distance_km: row["distance_km"],
    rank: row["rank"],
    position: row["position"],
  };
}

export function parseCommunityLeaderboard(
  value: unknown,
  userId: string,
  type: CommunityActivityType,
  timezone: string,
): CommunityLeaderboardPage {
  const data = object(value);
  if (
    data["activity_type"] !== type ||
    data["timezone"] !== timezone ||
    !date(data["week_start"]) ||
    !date(data["week_end"]) ||
    new Date(data["week_start"] + "T00:00:00Z").getUTCDay() !== 1 ||
    Date.parse(data["week_end"]) - Date.parse(data["week_start"]) !== 6 * 86400000 ||
    typeof data["participants"] !== "number" ||
    !Number.isSafeInteger(data["participants"]) ||
    data["participants"] < 0 ||
    !Array.isArray(data["rows"]) ||
    data["rows"].length > 20
  )
    throw invalid();
  const rows = data["rows"].map(rank);
  if (new Set(rows.map((row) => row.user_id)).size !== rows.length) throw invalid();
  let self: CommunitySelfRank | null = null;
  if (data["self"] !== null) {
    const own = object(data["self"]);
    const base = rank(own);
    if (
      base.user_id !== userId ||
      !(
        own["distance_to_next_rank_km"] === null ||
        (distance(own["distance_to_next_rank_km"]) && own["distance_to_next_rank_km"] > 0)
      ) ||
      !(own["distance_to_break_tie_km"] === null || own["distance_to_break_tie_km"] === 0.01)
    )
      throw invalid();
    self = {
      ...base,
      distance_to_next_rank_km: own["distance_to_next_rank_km"],
      distance_to_break_tie_km: own["distance_to_break_tie_km"],
    };
  }
  let next: CommunityRankCursor | null = null;
  if (data["next_cursor"] !== null) {
    const cursor = object(data["next_cursor"]);
    const last = rows.at(-1);
    if (!last || cursor["user_id"] !== last.user_id || cursor["distance_km"] !== last.distance_km)
      throw invalid();
    next = { user_id: last.user_id, distance_km: last.distance_km };
  }
  return {
    activity_type: type,
    timezone,
    week_start: data["week_start"],
    week_end: data["week_end"],
    participants: data["participants"],
    rows,
    self,
    next_cursor: next,
  };
}

export function communityLeaderboardOptions(
  client: QueryClient,
  userId: string | undefined,
  type: CommunityActivityType,
  timezone: string | null,
  privacyPending = false,
) {
  const zone = timezone ? communityTimezone(timezone) : null;
  const queryKey = [...communityLeaderboardKey(userId), type, zone] as const;
  const fetchPage = accountQueryFn(
    userId,
    async (
      { signal, pageParam }: { signal: AbortSignal; pageParam: CommunityRankCursor | null },
      checkAccount,
    ): Promise<CommunityLeaderboardPage> => {
      // enabled:false also needs a hard guard against manual fetchQuery/refetch calls.
      if (!communityLeaderboardEnabled) throw new CommunityLeaderboardUnavailable();
      if (!userId || !zone) throw new Error("A valid account and timezone are required");
      const checkRelationship = communityLeaderboardGuard(client, userId, signal);
      const check = () => {
        checkAccount();
        checkRelationship();
        if (!onlineManager.isOnline()) throw new CancelledError();
      };
      check();
      try {
        const { data, error } = await leaderboardRpc("community_weekly_leaderboard", {
          _activity_type: type,
          _timezone: zone,
          _limit: 20,
          ...(pageParam
            ? { _after_distance: pageParam.distance_km, _after_user: pageParam.user_id }
            : {}),
        }).abortSignal(signal);
        check();
        if (error) {
          const code = object(error)["code"];
          if (code === "PGRST202" || code === "42883") throw new CommunityLeaderboardUnavailable();
          throw error;
        }
        return parseCommunityLeaderboard(data, userId, type, zone);
      } catch (error) {
        check();
        const entry = client.getQueryCache().find({ queryKey, exact: true });
        // A manual cache write also replaces TanStack's cancellation revert snapshot.
        if (entry?.state.data !== undefined)
          entry.setData(undefined, { manual: true, updatedAt: 0 });
        throw error;
      }
    },
  );
  return infiniteQueryOptions({
    queryKey,
    enabled: communityLeaderboardEnabled && !!userId && !!zone && !privacyPending,
    staleTime: 30_000,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    // A retry can reuse pages captured before a failed authorization refresh.
    retry: false,
    initialPageParam: null as CommunityRankCursor | null,
    queryFn: fetchPage,
    getNextPageParam: (last, pages, cursor) => {
      const next = last.next_cursor;
      if (!next || (next.user_id === cursor?.user_id && next.distance_km === cursor["distance_km"]))
        return undefined;
      return pages
        .slice(0, -1)
        .some(
          (p) =>
            p.next_cursor?.user_id === next.user_id &&
            p.next_cursor.distance_km === next.distance_km,
        )
        ? undefined
        : next;
    },
    select: (data) => {
      const first = data["pages"][0];
      if (first && data["pages"].some((page) => page.week_start !== first.week_start))
        throw new Error("The week changed. Refresh rankings.");
      return data;
    },
  });
}

/** Clear before reconnect can continue a paused read or show an earlier authorization. */
export function subscribeToLeaderboardConnection(
  client: QueryClient,
  userId: string | undefined,
  onChange: () => void,
) {
  if (!userId) return onlineManager.subscribe(onChange);
  const cache = client.getQueryCache();
  const filter = { queryKey: communityLeaderboardKey(userId) };
  const clearOffline = (online: boolean) => {
    if (online) return;
    notifyManager.batch(() => {
      for (const entry of cache.findAll(filter)) {
        if (entry.getObserversCount()) entry.reset();
        else cache.remove(entry);
      }
    });
  };
  const stopOnline = onlineManager.subscribe((online) => {
    clearOffline(online);
    onChange();
  });
  const stopCache = cache.subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "pause" &&
      event.query.queryKey[0] === "community" &&
      event.query.queryKey[1] === userId &&
      event.query.queryKey[2] === "leaderboard" &&
      (event.query.state.data !== undefined || event.query.state.fetchMeta?.fetchMore)
    ) {
      // An infinite query's retry can still hold the old pages in its closure.
      event.query.reset();
    }
  });
  clearOffline(onlineManager.isOnline());
  return () => {
    stopOnline();
    stopCache();
  };
}

/** Preserve server order and server rank; overlapping live pages never render a user twice. */
export function communityRankRows(pages: CommunityLeaderboardPage[]) {
  const seen = new Set<string>();
  return pages.flatMap((page) =>
    page.rows.filter((row) => {
      if (seen.has(row["user_id"])) return false;
      seen.add(row["user_id"]);
      return true;
    }),
  );
}
export const communityKm = (km: number) =>
  new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }).format(km);
export function communityWeekLabel(start: string, end: string) {
  const format = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return `${format.format(new Date(start + "T12:00:00Z"))} – ${format.format(new Date(end + "T12:00:00Z"))}`;
}
