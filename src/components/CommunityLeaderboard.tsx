import { useCallback, useState, useSyncExternalStore } from "react";
import { onlineManager, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { communityLeaderboardEnabled } from "@/lib/community-features";
import { communityPrivacyOptions } from "@/lib/community-query";
import {
  CommunityLeaderboardUnavailable,
  communityKm,
  communityLeaderboardOptions,
  communityRankRows,
  communityTimezone,
  communityWeekLabel,
  subscribeToLeaderboardConnection,
  type CommunityActivityType,
  type CommunityLeaderboardPage,
} from "@/lib/community-leaderboard";

const button =
  "min-h-11 rounded-xl px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const isOnline = () => onlineManager.isOnline();

export function CommunityLeaderboard() {
  // Do not even mount query observers while the unapplied backend is disabled.
  if (!communityLeaderboardEnabled)
    return (
      <section aria-label="Friends leaderboard" className="rounded-2xl bg-card p-4">
        <h2 className="text-sm font-semibold">Friends leaderboard</h2>
        <p className="mt-1 text-sm text-muted-foreground">Weekly rankings coming soon</p>
      </section>
    );
  return <CommunityLeaderboardLive />;
}

export function CommunityLeaderboardLive() {
  const { user } = useAuth();
  const client = useQueryClient();
  const [type, setType] = useState<CommunityActivityType>("run");
  const timezone = communityTimezone();
  const privacy = useQuery(communityPrivacyOptions(user?.id));
  const privacyPending = privacy.data > 0;
  const subscribe = useCallback(
    (onChange: () => void) => subscribeToLeaderboardConnection(client, user?.id, onChange),
    [client, user?.id],
  );
  const online = useSyncExternalStore(subscribe, isOnline, () => true);
  const query = useInfiniteQuery(
    communityLeaderboardOptions(client, user?.id, type, timezone, privacyPending),
  );
  return (
    <CommunityLeaderboardPanel
      userId={user?.id}
      type={type}
      onTypeChange={setType}
      query={query}
      timezone={timezone}
      privacyPending={privacyPending}
      online={online}
    />
  );
}

export function CommunityLeaderboardPanel({
  userId,
  type,
  onTypeChange,
  query,
  timezone,
  privacyPending = false,
  online = true,
}: {
  userId: string | undefined;
  type: CommunityActivityType;
  onTypeChange: (type: CommunityActivityType) => void;
  query: UseInfiniteQueryResult<InfiniteData<CommunityLeaderboardPage>, Error>;
  timezone: string | null;
  privacyPending?: boolean;
  online?: boolean;
}) {
  const first = query.data?.pages[0];
  const rows = communityRankRows(query.data?.pages ?? []);
  const own = first?.self;
  const loading = query.isPending || (query.isFetching && (!query.isFetchingNextPage || !first));
  const paused = !online || query.fetchStatus === "paused";
  return (
    <section
      aria-label="Friends leaderboard"
      aria-busy={!paused && (query.isFetching || privacyPending)}
      className="min-w-0 rounded-2xl bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">This week · km</h2>
        <div
          role="group"
          aria-label="Leaderboard activity"
          className="grid grid-cols-2 rounded-xl bg-elevated p-1"
        >
          {(["run", "ride"] as const).map((activity) => (
            <button
              key={activity}
              type="button"
              aria-pressed={type === activity}
              disabled={privacyPending}
              onClick={() => onTypeChange(activity)}
              className={`${button} ${type === activity ? "bg-muted text-foreground" : "text-muted-foreground"}`}
            >
              {activity === "run" ? "Run" : "Ride"}
            </button>
          ))}
        </div>
      </div>
      {!timezone ? (
        <p role="alert" className="mt-3 text-sm text-muted-foreground">
          Your device timezone could not be read. Check your device settings, then reopen Community.
        </p>
      ) : privacyPending ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          Updating connections…
        </p>
      ) : paused ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          Offline or reconnecting. Rankings will return after a fresh check.
        </p>
      ) : query.isError ? (
        <div className="mt-3 text-sm">
          <p role="alert" className="text-muted-foreground">
            {query.error instanceof CommunityLeaderboardUnavailable
              ? "Weekly rankings are not available yet."
              : "Could not load weekly rankings. Refresh to try again."}
          </p>
          {!(query.error instanceof CommunityLeaderboardUnavailable) && (
            <button
              type="button"
              className={`${button} mt-2 border border-border`}
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Refresh rankings
            </button>
          )}
        </div>
      ) : loading || !userId ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          Loading weekly rankings…
        </p>
      ) : first ? (
        <>
          <p className="mt-2 text-xs text-muted-foreground">
            {communityWeekLabel(first.week_start, first.week_end)}
          </p>
          {rows.length ? (
            <ol
              aria-label={type === "run" ? "Running rankings" : "Cycling rankings"}
              className="mt-2"
            >
              {rows.map((row) => (
                <li
                  key={row.user_id}
                  data-current-user={row.user_id === userId || undefined}
                  aria-current={row.user_id === userId ? "true" : undefined}
                  className={`grid min-h-11 grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-2 rounded-xl px-2 py-2 text-sm ${row.user_id === userId ? "bg-primary/10 text-primary" : "text-foreground"}`}
                >
                  <span className="tabular-nums" aria-label={`Rank ${row.rank}`}>
                    #{row.rank}
                  </span>
                  <span className="min-w-0 break-all font-medium">
                    {row.user_id === userId
                      ? "You"
                      : row.username
                        ? `@${row.username}`
                        : "Tempo user"}
                  </span>
                  <span className="whitespace-nowrap font-semibold tabular-nums">
                    {communityKm(row.distance_km)}
                    <span className="sr-only"> km</span>
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">No rankings yet</p>
          )}
          {own && (
            <div className="mt-3 border-t border-border pt-3 text-sm" aria-label="Your ranking">
              <p className="font-medium">
                {own.distance_to_break_tie_km !== null ? "Tied at" : "Your rank"} #{own.rank}{" "}
                <span className="font-normal text-muted-foreground">of {first.participants}</span>
              </p>
              {own.distance_to_next_rank_km !== null ? (
                <p className="mt-1 text-muted-foreground">
                  {communityKm(own.distance_to_next_rank_km)} km to pass the next friend
                </p>
              ) : own.distance_to_break_tie_km === null && first.participants > 1 ? (
                <p className="mt-1 text-muted-foreground">You’re in first place</p>
              ) : null}
              {own.distance_to_break_tie_km !== null && (
                <p className="mt-1 text-muted-foreground">
                  {communityKm(own.distance_to_break_tie_km)} km to break the tie
                </p>
              )}
            </div>
          )}
          <p className="mt-3 text-xs text-muted-foreground">Equal distances share a rank.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {query.hasNextPage && (
              <button
                type="button"
                className={`${button} border border-border`}
                disabled={query.isFetching}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage ? "Loading…" : "Load more rankings"}
              </button>
            )}
            <button
              type="button"
              className={`${button} text-muted-foreground`}
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Refresh rankings
            </button>
          </div>
        </>
      ) : (
        <p role="alert" className="mt-3 text-sm text-muted-foreground">
          Rankings are unavailable. Reopen Community to try again.
        </p>
      )}
    </section>
  );
}
