import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { onlineManager, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Flame } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { withdrawCommunityRecognition } from "@/lib/community-recognition";
import { communityFeedEnabled } from "@/lib/community-features";
import { communityPrivacyOptions } from "@/lib/community-query";
import {
  communityFeedOptions,
  communityFeedMutationOptions,
  clearCommunityFeedReads,
  communityFeedBlocked,
  communityFeedEvents,
  setCommunityFlame,
  communityPublicationTime,
  communityActivityDate,
  communityEventTitle,
  communityEventMetrics,
  type CommunityFeedEvent,
} from "@/lib/community-feed";
const button =
  "min-h-11 rounded-xl px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
export function CommunityActivityFeed() {
  if (!communityFeedEnabled) return null;
  return <CommunityActivityFeedAccount />;
}
function CommunityActivityFeedAccount() {
  const { user } = useAuth();
  return user ? <CommunityActivityFeedLive key={user.id} userId={user.id} /> : null;
}
export function CommunityActivityFeedLive({ userId }: { userId: string }) {
  const client = useQueryClient();
  const privacy = useQuery(communityPrivacyOptions(userId));
  const privacyPending = privacy.data > 0;
  const mutation = useQuery(communityFeedMutationOptions(userId));
  const online = useSyncExternalStore(
    onlineManager.subscribe,
    () => onlineManager.isOnline(),
    () => true,
  );
  const query = useInfiniteQuery(communityFeedOptions(client, userId, privacyPending));
  const paused = !online || query.fetchStatus === "paused";
  useEffect(() => {
    if (paused) void clearCommunityFeedReads(client, userId);
  }, [client, userId, paused]);
  const locks = useRef(new Set<string>());
  const withdrawals = useRef(new Map<string, string>());
  const [removing, setRemoving] = useState<CommunityFeedEvent | null>(null);
  const [busy, setBusy] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const react = async (event: CommunityFeedEvent) => {
    if (
      locks.current.size ||
      mutation.data ||
      privacyPending ||
      communityFeedBlocked(query, online)
    )
      return;
    locks.current.add(event.id);
    setBusy([...locks.current]);
    setError(null);
    try {
      await setCommunityFlame(client, userId, event.id, !event.has_flame);
    } catch {
      setError("Could not confirm your reaction. Refresh activity before trying again.");
    } finally {
      locks.current.delete(event.id);
      setBusy([...locks.current]);
    }
  };
  const remove = async (e: CommunityFeedEvent) => {
    if (
      locks.current.size ||
      mutation.data ||
      privacyPending ||
      communityFeedBlocked(query, online)
    )
      return;
    locks.current.add(e.id);
    setBusy([...locks.current]);
    setError(null);
    const token = withdrawals.current.get(e.id) ?? crypto.randomUUID();
    withdrawals.current.set(e.id, token);
    try {
      const result = await withdrawCommunityRecognition(client, userId, e.id, token);
      setRemoving(null);
      if (result.refreshFailed) setError("Post removed; activity could not be refreshed.");
    } catch {
      setError("Could not confirm removal. Refresh or retry the same removal request.");
    } finally {
      locks.current.delete(e.id);
      setBusy([...locks.current]);
    }
  };
  const refreshing = query.isFetching && !query.isFetchingNextPage;
  const hidden = privacyPending || mutation.data || communityFeedBlocked(query, online);
  return (
    <>
      <CommunityActivityFeedPanel
        events={hidden ? [] : communityFeedEvents(query.data?.pages ?? [])}
        userId={userId}
        loading={query.isPending || refreshing || mutation.data}
        paused={paused}
        privacyPending={privacyPending}
        error={query.isError ? "Could not load friends’ activity. Refresh to try again." : error}
        busy={busy}
        fetching={query.isFetching || mutation.data || paused}
        hasNextPage={!!query.hasNextPage}
        onFlame={(e) => void react(e)}
        onWithdraw={(e) => setRemoving(e)}
        onRetry={() => {
          setError(null);
          void query.refetch();
        }}
        onMore={() => void query.fetchNextPage()}
      />
      {removing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy.length) setRemoving(null);
          }}
        >
          <DialogContent className="w-[calc(100%-2rem)] rounded-2xl p-4">
            <DialogTitle>Remove shared post?</DialogTitle>
            <DialogDescription>
              Your recorded activities and private achievements will remain. This post cannot be
              shared again.
            </DialogDescription>
            <div className="flex flex-wrap gap-2">
              <button className={button} disabled={!!busy.length} onClick={() => setRemoving(null)}>
                Cancel
              </button>
              <button
                className={button}
                disabled={
                  !!busy.length ||
                  privacyPending ||
                  mutation.data ||
                  communityFeedBlocked(query, online)
                }
                onClick={() => void remove(removing)}
              >
                Remove shared post
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
export function CommunityActivityFeedPanel({
  events,
  userId,
  loading = false,
  paused = false,
  privacyPending = false,
  error = null,
  busy = [],
  fetching = false,
  hasNextPage = false,
  onFlame,
  onWithdraw,
  onRetry,
  onMore,
}: {
  events: CommunityFeedEvent[];
  userId: string;
  loading?: boolean;
  paused?: boolean;
  privacyPending?: boolean;
  error?: string | null;
  busy?: string[];
  fetching?: boolean;
  hasNextPage?: boolean;
  onFlame: (event: CommunityFeedEvent) => void;
  onWithdraw?: (event: CommunityFeedEvent) => void;
  onRetry: () => void;
  onMore: () => void;
}) {
  const visible = !privacyPending && !loading && !paused && !error;
  return (
    <section
      aria-label="Friends activity"
      aria-busy={loading || fetching || privacyPending}
      className="min-w-0 space-y-3 rounded-2xl bg-card p-4"
    >
      <h2 className="text-sm font-semibold">Friends’ activity</h2>
      {privacyPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Updating connections…
        </p>
      ) : paused ? (
        <p role="status" className="text-sm text-muted-foreground">
          Offline or reconnecting. Activity stays hidden until the server can check access again.
        </p>
      ) : loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading activity…
        </p>
      ) : error ? (
        <div role="alert">
          <p className="text-sm text-muted-foreground">{error}</p>
          <button
            type="button"
            className={`${button} mt-2 border border-border`}
            disabled={fetching}
            onClick={onRetry}
          >
            Retry activity
          </button>
        </div>
      ) : null}
      {visible && (
        <>
          {events.length ? (
            <ul className="divide-y divide-border">
              {events.map((event) => (
                <li key={event.id} className="min-w-0 py-3 first:pt-0">
                  <p className="break-all text-sm font-medium">
                    {event.actor_user_id === userId
                      ? "You"
                      : event.username
                        ? `@${event.username}`
                        : "Tempo user"}
                  </p>
                  <p className="mt-1 text-[15px] font-medium">{communityEventTitle(event)}</p>
                  {event.event_type !== "recognition" ? (
                    <p className="mt-1 break-words text-sm text-muted-foreground">
                      <time dateTime={event.activity_date}>
                        {communityActivityDate(event.activity_date)}
                      </time>{" "}
                      · {communityEventMetrics(event)}
                    </p>
                  ) : event.disclosure === "named" ? (
                    <p className="mt-1 break-words text-sm text-muted-foreground">
                      {communityEventMetrics(event)}
                    </p>
                  ) : null}
                  <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <time
                      dateTime={event.published_at}
                      title={new Date(event.published_at).toLocaleString()}
                      className="text-xs text-muted-foreground"
                    >
                      Shared {communityPublicationTime(event.published_at)}
                    </time>
                    {event.event_type === "recognition" &&
                      event.actor_user_id === userId &&
                      onWithdraw && (
                        <button
                          className={`${button} text-muted-foreground`}
                          disabled={fetching || busy.length > 0}
                          onClick={() => onWithdraw(event)}
                        >
                          Remove shared post
                        </button>
                      )}
                    <button
                      type="button"
                      aria-pressed={event.has_flame}
                      aria-label={`${event.has_flame ? "Remove" : "Add"} flame for ${event.username ? `@${event.username}` : "Tempo user"}’s ${event.event_type}`}
                      disabled={busy.length > 0 || fetching}
                      onClick={() => onFlame(event)}
                      className={`${button} inline-flex min-w-11 items-center gap-2 ${event.has_flame ? "bg-primary/10 text-primary" : "bg-elevated text-muted-foreground"}`}
                    >
                      <Flame aria-hidden="true" className="h-4 w-4" />
                      <span className="tabular-nums">{event.flame_count}</span>
                      {busy.includes(event.id) && <span className="sr-only">Saving reaction</span>}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              No activity yet. New shared activity will appear here.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {hasNextPage && (
              <button
                type="button"
                className={`${button} border border-border`}
                disabled={fetching || busy.length > 0}
                onClick={onMore}
              >
                {fetching ? "Loading…" : "Load more activity"}
              </button>
            )}
            <button
              type="button"
              className={`${button} text-muted-foreground`}
              disabled={fetching || busy.length > 0}
              onClick={onRetry}
            >
              Refresh activity
            </button>
          </div>
        </>
      )}
    </section>
  );
}
