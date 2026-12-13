import {
  createFileRoute,
  Outlet,
  redirect,
  useRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { PageSkeleton } from "@/components/PageSkeleton";
import { AppShell } from "@/components/AppShell";
import {
  assertCurrentAuthIdentity,
  captureAuthIdentity,
  authenticatedUserQueryOptions,
  syncProfile,
} from "@/lib/auth";
import { accountProfileQueryOptions } from "@/lib/account-profile";
import { DataError } from "@/components/ui-kit";
import { isNetworkError, userFacingError } from "@/lib/network-errors";
import { reportLovableError } from "@/lib/lovable-error-reporting";
import { useEffect } from "react";
import { accountProductMode, bulkOwnerQueryOptions } from "@/lib/bulk-access";
import { isExpectedQueryCancellation } from "@/lib/query-cancellation";
import { QueryCancellationRecovery } from "@/components/QueryCancellationRecovery";
import { startupDiagnostic, withStartupDeadline } from "@/lib/startup";
import { rememberDestination, sanitizeDestination } from "@/lib/pending-destination";
import { isGenericLaunch, recordLaunch } from "@/lib/launch-intent";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ context, location, cause, abortController }) => {
    // An unmarked home-screen launch (often the old "/challenge" start_url) is generic: /today picks
    // Today for fitness, Challenge for core. Runs before sign-in can remember it as a destination.
    if (cause !== "preload" && isGenericLaunch(location.href))
      throw redirect({ to: "/today", replace: true });
    const revision = captureAuthIdentity();
    const assertCurrent = (userId?: string | null) =>
      assertCurrentAuthIdentity(revision, abortController.signal, userId);
    const user = await withStartupDeadline(
      context.queryClient.fetchQuery(authenticatedUserQueryOptions()),
      "authentication",
      () => {
        void context.queryClient.cancelQueries({ queryKey: ["authenticated-user"], exact: true });
      },
    );
    assertCurrent(user?.id ?? null);
    if (!user) {
      // Keep where they were heading (an invitation link, typically) through sign-in.
      const destination = sanitizeDestination(location.href);
      if (destination) rememberDestination(destination);
      throw redirect({
        to: "/auth",
        search: destination ? { redirect: destination } : {},
        replace: true,
      });
    }
    startupDiagnostic("auth_resolved", { signedIn: true });
    startupDiagnostic("profile_begin");
    const [initialProfile, memberships] = await Promise.all([
      withStartupDeadline(
        context.queryClient.ensureQueryData(accountProfileQueryOptions(user.id)),
        "profile",
        () => {
          void context.queryClient.cancelQueries({
            queryKey: ["account-profile", user.id],
            exact: true,
          });
        },
      ),
      withStartupDeadline(
        context.queryClient.ensureQueryData(bulkOwnerQueryOptions(user.id)),
        "memberships",
        () => {
          void context.queryClient.cancelQueries({
            queryKey: ["bulk-memberships", user.id],
            exact: true,
          });
        },
      ),
    ]);
    assertCurrent(user.id);
    startupDiagnostic("profile_resolved", { present: initialProfile !== null });
    startupDiagnostic("memberships_resolved", { present: memberships.length > 0 });
    startupDiagnostic("mode_resolved", { mode: accountProductMode(memberships) });
    recordLaunch(() => ({ mode: accountProductMode(memberships) }));
    let profile = initialProfile;
    if (!profile) {
      await withStartupDeadline(syncProfile(user), "profile sync");
      assertCurrent(user.id);
      // Mark stale only: the explicit bounded fetch below owns the refresh.
      await context.queryClient.invalidateQueries({
        queryKey: ["account-profile", user.id],
        refetchType: "none",
      });
      profile = await withStartupDeadline(
        context.queryClient.fetchQuery(accountProfileQueryOptions(user.id)),
        "profile refresh",
        () => {
          void context.queryClient.cancelQueries({
            queryKey: ["account-profile", user.id],
            exact: true,
          });
        },
      );
      assertCurrent(user.id);
      startupDiagnostic("profile_resolved", { present: profile !== null });
    }
    const onboardingRequired = !profile?.account_onboarded_at || !profile.username;
    startupDiagnostic("onboarding_resolved", { required: onboardingRequired });
    if (onboardingRequired && location.pathname !== "/onboarding") {
      // Onboarding runs first, then we come back to the page they opened.
      rememberDestination(location.href);
      throw redirect({ to: "/onboarding", replace: true });
    }
    return { user };
  },
  component: AuthenticatedLayout,
  pendingComponent: AuthenticatedPending,
  pendingMs: 0,
  pendingMinMs: 0,
  errorComponent: AuthenticatedRouteError,
});

function AuthenticatedRouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const cancelled = isExpectedQueryCancellation(error);
  useEffect(() => {
    if (!cancelled && !isNetworkError(error)) {
      console.error(error);
      reportLovableError(error, { boundary: "authenticated_startup_route" });
    }
  }, [cancelled, error]);
  if (cancelled) {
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
      <div className="w-full">
        <DataError
          message={userFacingError(error, "load your account")}
          onRetry={() => {
            reset();
            void router.invalidate();
          }}
        />
      </div>
    </AppShell>
  );
}

function AuthenticatedLayout() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

function AuthenticatedPending() {
  return (
    <AppShell>
      <PageSkeleton label="Checking your account" />
    </AppShell>
  );
}
