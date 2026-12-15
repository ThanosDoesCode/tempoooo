import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ChallengeInvitationList } from "./ChallengeInvitations";
import { useNotificationInbox } from "@/lib/account-notifications";
import { usePaginatedNotificationInbox } from "@/lib/account-notification-history";
import { accountNotificationHistoryEnabled } from "@/lib/account-notification-history-feature";
import {
  isCommunityNotification,
  notificationMessage,
  type AccountNotification,
} from "@/lib/account-notification-model";
import { supabase } from "@/integrations/supabase/client";
import { refreshAcknowledgedNotifications } from "@/lib/account-notification-sync";
import { useNotificationAction } from "./useNotificationAction";

const useInbox = accountNotificationHistoryEnabled
  ? usePaginatedNotificationInbox
  : useNotificationInbox;

export function AccountNotificationInbox() {
  const inbox = useInbox();
  const { events, invitations } = inbox;
  const pagination = "pagination" in inbox ? inbox.pagination : undefined;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pending, error, notice, begin } = useNotificationAction();
  const actionable = new Set(invitations.data?.map((invitation) => invitation.invitation_id));
  const history =
    events.data?.filter(
      (event) =>
        event.event_type !== "challenge_invitation_received" ||
        !(event.invitation_id && actionable.has(event.invitation_id)),
    ) ?? [];
  const emptyHistory = pagination
    ? pagination.verified &&
      !pagination.hasMore &&
      events.data?.length === 0 &&
      invitations.data !== undefined &&
      invitations.fetchStatus === "idle"
    : !history.length;

  const read = async (event: AccountNotification, open = false) => {
    const action = begin(event.id, event.recipient_user_id);
    if (!action) return;
    let acknowledged = !!event.read_at;
    try {
      if (!event.read_at) {
        const result = await (supabase.rpc as unknown as UntypedRpc)(
          "mark_account_notification_read",
          {
            _notification: event.id,
          },
        );
        if (result.error || !result.data) throw new Error("Read receipt unavailable");
        acknowledged = true;
        const refreshed = await refreshAcknowledgedNotifications(queryClient, action.scope);
        if (!action.isCurrent()) return;
        if (!refreshed) action.setNotice("Marked as read. Refresh to sync notifications.");
      }
      if (open) {
        if (isCommunityNotification(event)) {
          await navigate({ to: "/community/$userId", params: { userId: event.actor_user_id } });
        } else if (event.challenge_id) {
          await navigate({ to: "/challenge", search: { challenge: event.challenge_id } });
        }
      }
    } catch {
      action.setError(
        acknowledged
          ? "Could not open this notification. Please try again."
          : "Could not update this notification. Please try again.",
      );
    } finally {
      action.finish();
    }
  };

  return (
    <div className="space-y-4">
      <ChallengeInvitationList invitations={invitations} inbox />
      {events.isLoading ? (
        <div
          className="h-20 animate-pulse rounded-2xl bg-card"
          aria-label="Loading notifications"
        />
      ) : null}
      {events.isError ? (
        <button
          type="button"
          className="min-h-11 text-sm font-semibold text-primary"
          onClick={() => void events.refetch()}
        >
          Retry notifications
        </button>
      ) : null}
      {pagination?.offline ? (
        <p role="status" className="text-sm text-muted-foreground">
          {events.data?.length
            ? "Offline. Showing last loaded notifications."
            : "Offline. Reconnect to verify notifications."}
        </p>
      ) : pagination?.stale ? (
        <p role="status" className="text-sm text-muted-foreground">
          Showing last loaded notifications.
        </p>
      ) : null}
      {!events.isLoading &&
      !invitations.isLoading &&
      !events.isError &&
      !invitations.isError &&
      emptyHistory &&
      !actionable.size ? (
        <div className="rounded-[20px] bg-card p-5">
          <h2 className="text-base font-semibold">You're all caught up.</h2>
          <p className="mt-1 text-sm text-muted-foreground">No new notifications.</p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {history.map((event) => (
        <article key={event.id} className="min-w-0 rounded-[20px] bg-card p-4">
          <p className={event.read_at ? "text-sm text-muted-foreground" : "text-sm font-semibold"}>
            {notificationMessage(event)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {new Date(event.created_at).toLocaleDateString()} · {event.read_at ? "Read" : "Unread"}
          </p>
          {event.event_type === "challenge_invitation_received" &&
          (!event.invitation_pending || Date.parse(event.invitation_expires_at) <= Date.now()) ? (
            <p className="mt-1 text-xs text-muted-foreground">
              This invitation is no longer pending.
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-x-4">
            {event.event_type !== "challenge_invitation_received" ? (
              <button
                type="button"
                disabled={pending === event.id}
                className="min-h-11 text-sm font-semibold text-primary disabled:opacity-50"
                onClick={() => void read(event, true)}
              >
                {isCommunityNotification(event) ? "Open profile" : "Open Challenge"}
              </button>
            ) : null}
            {!event.read_at ? (
              <button
                type="button"
                disabled={pending === event.id}
                className="min-h-11 text-sm text-muted-foreground disabled:opacity-50"
                onClick={() => void read(event)}
              >
                Mark as read
              </button>
            ) : null}
          </div>
        </article>
      ))}
      {pagination?.reset && pagination.hasMore ? (
        <p role="status" className="text-xs text-muted-foreground">
          History refreshed from the newest notifications. Load more to reopen older pages.
        </p>
      ) : null}
      {pagination?.laterFailure ? (
        <p role="status" className="text-sm text-muted-foreground">
          Could not load older notifications.
        </p>
      ) : null}
      {pagination?.hasMore ? (
        <button
          type="button"
          className="min-h-11 w-full rounded-xl border border-border px-4 text-sm font-semibold disabled:opacity-60"
          disabled={!pagination.canLoad}
          onClick={pagination.loadMore}
        >
          {pagination.loadingMore
            ? "Loading older notifications…"
            : pagination.laterFailure
              ? "Retry load more"
              : "Load more"}
        </button>
      ) : null}
      {pagination?.stale && !pagination.offline && !events.isError && !pagination.laterFailure ? (
        <button
          type="button"
          className="min-h-11 text-sm font-semibold text-primary"
          disabled={!pagination.canRefresh}
          onClick={() => void events.refetch()}
        >
          Refresh history
        </button>
      ) : null}
    </div>
  );
}

// Notification objects are absent from the generated schema until their migration is applied.
type UntypedRpc = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: unknown }>;
