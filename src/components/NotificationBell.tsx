import { Link, useLocation } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { useNotificationInbox } from "@/lib/account-notifications";
import {
  accountNotificationBadgeEnabled,
  useAccountNotificationBadge,
} from "@/lib/account-notification-badge-query";

const MAIN_HEADERS = new Set([
  "/bulk",
  "/today",
  "/challenge",
  "/community",
  "/bulk/progress",
  "/progress",
  "/profile",
  "/you",
]);

/** Actionable account events, separate from browser/push notification settings. */
export function NotificationBell() {
  const { pathname } = useLocation();
  if (!MAIN_HEADERS.has(pathname.replace(/\/$/, ""))) return null;
  return accountNotificationBadgeEnabled ? (
    <BoundedNotificationBell />
  ) : (
    <VisibleNotificationBell />
  );
}

function VisibleNotificationBell() {
  const { badgeCount: count } = useNotificationInbox();
  return <NotificationBellLink count={count} state="confirmed" />;
}

function BoundedNotificationBell() {
  const badge = useAccountNotificationBadge();
  return (
    <NotificationBellLink count={"count" in badge ? badge.count : undefined} state={badge.state} />
  );
}

function NotificationBellLink({
  count,
  state,
}: {
  count: number | undefined;
  state: "unknown" | "stale" | "confirmed";
}) {
  const label =
    state === "unknown"
      ? "Notifications, unread count unavailable"
      : state === "stale"
        ? `Notifications, last confirmed ${count} unread, may be out of date`
        : count
          ? `Notifications, ${count} unread`
          : "Notifications";
  const display = count !== undefined && count > 99 ? "99+" : count;
  return (
    <Link
      to="/notifications"
      preload="intent"
      aria-label={label}
      className="relative grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-elevated"
    >
      <Bell className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
      {state !== "confirmed" || (count ?? 0) > 0 ? (
        <span
          aria-hidden="true"
          className={`absolute right-0 top-0 grid min-h-4 min-w-4 place-items-center rounded-full px-1 text-[9px] font-bold ring-2 ring-background ${state === "confirmed" ? "bg-danger text-white" : "bg-elevated text-muted-foreground"}`}
        >
          {state === "unknown" ? "—" : state === "stale" ? `~${display}` : display}
        </span>
      ) : null}
    </Link>
  );
}
