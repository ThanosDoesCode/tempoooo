import { PageSkeleton } from "@/components/PageSkeleton";
import {
  createFileRoute,
  Outlet,
  redirect,
  useNavigate,
  useRouter,
  useLocation,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { bulkOwnerQueryOptions, preferredBulkMembership, useMemberships } from "@/lib/bulk-access";
import {
  clearBulk,
  loadBulk,
  prefetchBulk,
  selectBulk,
  useAppData,
  useBulkMeta,
} from "@/lib/store";
import { AppShell, PageHeader } from "@/components/AppShell";
import { DataError } from "@/components/ui-kit";
import { developmentErrorDiagnostic, userFacingError } from "@/lib/network-errors";
import { isExpectedQueryCancellation } from "@/lib/query-cancellation";
import { withStartupDeadline } from "@/lib/startup";
import { QueryCancellationRecovery } from "@/components/QueryCancellationRecovery";
import { assertCurrentAuthIdentity, captureAuthIdentity } from "@/lib/auth";

// These routes use their own readers and only need the selected profile from the Bulk store.
function usesBulkMetadataOnly(pathname: string) {
  return (
    pathname === "/bulk/progress/achievements" ||
    pathname === "/bulk/progress/endurance" ||
    pathname === "/bulk/progress/endurance/"
  );
}

export const Route = createFileRoute("/_authenticated/bulk")({
  beforeLoad: async ({ context, location, abortController }) => {
    const revision = captureAuthIdentity();
    const check = () =>
      assertCurrentAuthIdentity(revision, abortController?.signal, context.user.id);
    check();
    const preferred = preferredBulkMembership(
      await withStartupDeadline(
        context.queryClient.ensureQueryData(bulkOwnerQueryOptions(context.user.id)),
        "memberships",
      ),
    );
    check();
    const today = location.pathname === "/bulk" || location.pathname === "/bulk/";
    if (!preferred && today) return;
    // Challenge-only accounts never get auto-launched into fitness onboarding when they reach a
    // fitness surface (a Progress/meal/workout tap or deep link). Show the gated screen with an
    // explicit "Start My Goal" action instead; onboarding stays opt-in.
    if (!preferred) throw redirect({ to: "/bulk-access-denied", replace: true });
    // Screens that consume the compatibility snapshot still hydrate it on intent or entry.
    if (!today && !usesBulkMetadataOnly(location.pathname))
      void prefetchBulk(preferred.bulk_profile_id).catch(() => {
        // BulkLayout owns snapshot loading/error UI; history never holds the global cover.
      });
  },
  component: BulkLayout,
  errorComponent: BulkRouteError,
});

function BulkRouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  useEffect(() => {
    if (!isExpectedQueryCancellation(error)) developmentErrorDiagnostic("bulk_route", error);
  }, [error]);
  if (isExpectedQueryCancellation(error)) {
    return (
      <QueryCancellationRecovery
        onRecover={() => {
          reset();
          void router.invalidate();
        }}
      />
    );
  }
  return (
    <AppShell>
      <PageHeader title="Plan unavailable" />
      <DataError
        message={userFacingError(error, "load your plan")}
        onRetry={() => {
          reset();
          void router.invalidate();
        }}
      />
    </AppShell>
  );
}

function BulkLayout() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { data: memberships, isLoading } = useMemberships();
  const { bulkId } = useBulkMeta();
  const data = useAppData();
  const today = pathname === "/bulk" || pathname === "/bulk/";
  const metadataOnly = usesBulkMetadataOnly(pathname);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!memberships) return;
    const preferred = preferredBulkMembership(memberships);
    if (!preferred) {
      clearBulk();
      if (!today) void navigate({ to: "/bulk-access-denied", replace: true });
      return;
    }
    if (today || metadataOnly) {
      if (metadataOnly) setError(null);
      selectBulk(preferred.bulk_profile_id, preferred.role);
      return;
    }
    if (preferred.bulk_profile_id !== bulkId || !data) {
      loadBulk(preferred.bulk_profile_id, preferred.role).catch((e: Error) => {
        developmentErrorDiagnostic("bulk_snapshot", e);
        setError(userFacingError(e, "load your plan"));
      });
    }
  }, [memberships, bulkId, navigate, pathname, today, metadataOnly, data]);

  if (error && !today && !metadataOnly) {
    return (
      <AppShell>
        <PageHeader title="Plan unavailable" />
        <DataError
          message={error}
          onRetry={() => {
            setError(null);
            const preferred = preferredBulkMembership(memberships);
            if (preferred)
              void loadBulk(preferred.bulk_profile_id, preferred.role).catch((e: Error) => {
                developmentErrorDiagnostic("bulk_snapshot_retry", e);
                setError(userFacingError(e, "load your plan"));
              });
          }}
        />
      </AppShell>
    );
  }
  const preferred = preferredBulkMembership(memberships);
  if (memberships && !preferred) return today ? <Outlet /> : null;
  if (
    isLoading ||
    (!memberships && !error) ||
    (preferred && (bulkId !== preferred.bulk_profile_id || (!today && !metadataOnly && !data)))
  ) {
    return <PageSkeleton label="Loading plan" />;
  }
  return <Outlet />;
}
