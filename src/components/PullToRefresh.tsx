import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { LoaderCircle, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { refreshBulk } from "@/lib/store";
import {
  PULL_REFRESH_HOLD_DISTANCE,
  PULL_REFRESH_THRESHOLD,
  pullGesture,
  refreshActiveContent,
} from "@/lib/pull-to-refresh";
import { captureSourceScope } from "@/lib/source-sync";

type PullStatus = "idle" | "pulling" | "refreshing" | "settling";
const refreshMessages = {
  refreshed: "Content refreshed",
  failed: "Refresh failed. Pull down to try again.",
  offline: "Offline. Reconnect to refresh.",
  paused: "Refresh paused. Pull down to try again.",
  pending: "Refresh not yet confirmed. Pull down to check again.",
  skipped: "Nothing to refresh yet.",
  obsolete: "",
};

export function PullToRefresh({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const start = useRef<{ x: number; y: number } | null>(null);
  const cancelled = useRef(false);
  const distanceRef = useRef(0);
  const settleTimer = useRef<{ id: number } | null>(null);
  const attempt = useRef<AbortController | null>(null);
  const snapshot = useRef<{ isCurrent: () => boolean; read: Promise<boolean> } | null>(null);
  const statusRef = useRef<PullStatus>("idle");
  const [distance, setDistance] = useState(0);
  const [status, setStatus] = useState<PullStatus>("idle");
  const [announcement, setAnnouncement] = useState("");
  const updateStatus = useCallback((next: typeof statusRef.current) => {
    statusRef.current = next;
    setStatus(next);
  }, []);
  const updateDistance = useCallback((next: number) => {
    distanceRef.current = next;
    setDistance(next);
  }, []);
  const clearSettleTimer = useCallback(() => {
    const timer = settleTimer.current;
    settleTimer.current = null;
    if (timer) window.clearTimeout(timer.id);
  }, []);
  const settle = useCallback(
    (message?: string) => {
      if (message !== undefined) setAnnouncement(message);
      updateStatus("settling");
      updateDistance(0);
      clearSettleTimer();
      const timer = {
        id: window.setTimeout(() => {
          if (settleTimer.current !== timer) return;
          settleTimer.current = null;
          if (statusRef.current === "settling") updateStatus("idle");
        }, 220),
      };
      settleTimer.current = timer;
    },
    [clearSettleTimer, updateDistance, updateStatus],
  );

  useEffect(() => {
    updateStatus("idle");
    updateDistance(0);
    setAnnouncement("");
    const begin = (event: TouchEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        statusRef.current === "refreshing" ||
        window.scrollY > 0 ||
        target?.closest("a, button, input, textarea, select, [role=dialog], [data-no-pull]")
      ) {
        start.current = null;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      start.current = { x: touch.clientX, y: touch.clientY };
      cancelled.current = false;
    };
    const move = (event: TouchEvent) => {
      const origin = start.current;
      const touch = event.touches[0];
      if (!origin || !touch || cancelled.current) return;
      const gesture = pullGesture(origin, { x: touch.clientX, y: touch.clientY }, window.scrollY);
      if (gesture.cancelled) {
        cancelled.current = true;
        updateDistance(0);
        return;
      }
      if (gesture.distance === 0) return;
      if (statusRef.current === "settling") clearSettleTimer();
      event.preventDefault();
      updateDistance(gesture.distance);
      updateStatus("pulling");
    };
    const end = () => {
      start.current = null;
      if (statusRef.current !== "pulling") return;
      if (distanceRef.current < PULL_REFRESH_THRESHOLD) {
        settle();
        return;
      }
      updateDistance(PULL_REFRESH_HOLD_DISTANCE);
      updateStatus("refreshing");
      setAnnouncement("Refreshing content");
      const controller = new AbortController();
      const scope = captureSourceScope(queryClient);
      attempt.current = controller;
      const isBulkRoute = pathname.startsWith("/bulk/");
      const readSnapshot = () => {
        if (snapshot.current?.isCurrent()) return snapshot.current.read;
        const read = refreshBulk().finally(() => {
          if (snapshot.current?.read === read) snapshot.current = null;
        });
        snapshot.current = { isCurrent: scope.isCurrent, read };
        return read;
      };
      void refreshActiveContent(
        queryClient,
        scope.isCurrent,
        controller.signal,
        isBulkRoute ? readSnapshot : undefined,
      ).then((result) => {
        if (attempt.current !== controller) return;
        attempt.current = null;
        const message = scope.isCurrent() ? refreshMessages[result] : "";
        if (
          message &&
          (result === "failed" ||
            result === "offline" ||
            result === "paused" ||
            result === "pending")
        ) {
          toast.message(message);
        }
        settle(message);
      });
    };
    const cancel = () => {
      start.current = null;
      cancelled.current = true;
      if (statusRef.current !== "refreshing") {
        clearSettleTimer();
        updateDistance(0);
        updateStatus("idle");
      }
    };
    document.addEventListener("touchstart", begin, { passive: true });
    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("touchend", end, { passive: true });
    document.addEventListener("touchcancel", cancel, { passive: true });
    return () => {
      attempt.current?.abort();
      attempt.current = null;
      start.current = null;
      clearSettleTimer();
      document.removeEventListener("touchstart", begin);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", cancel);
    };
  }, [pathname, queryClient, clearSettleTimer, settle, updateDistance, updateStatus]);

  const ready = distance >= PULL_REFRESH_THRESHOLD;
  const visible = status !== "idle";
  const progress = Math.min(1, distance / PULL_REFRESH_THRESHOLD);
  return (
    // Clip the pulled-down surface so the pull never makes the page taller (which flashed the scrollbar).
    <div className="relative min-h-screen overflow-y-clip overscroll-y-contain">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-30 flex justify-center transition-[opacity,transform] duration-150 ease-out"
        style={{
          opacity: visible ? Math.max(0.2, progress) : 0,
          transform: `translateY(${visible ? Math.min(14, distance * 0.18) : -12}px) scale(${0.82 + progress * 0.18})`,
        }}
      >
        <span
          className={`grid h-8 w-8 place-items-center rounded-full border bg-card/95 shadow-md backdrop-blur ${ready || status === "refreshing" ? "border-primary/50 text-primary" : "border-border text-muted-foreground"}`}
        >
          {status === "refreshing" ? (
            <LoaderCircle className="h-4 w-4 animate-spin" />
          ) : (
            <RotateCw
              className="h-4 w-4"
              style={{ transform: `rotate(${Math.round(progress * 210)}deg)` }}
            />
          )}
        </span>
      </div>
      <div
        className="tempo-pull-surface"
        style={{
          transform: `translate3d(0, ${distance}px, 0)`,
          transition: status === "pulling" ? "none" : undefined,
        }}
        aria-busy={status === "refreshing"}
      >
        {children}
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
