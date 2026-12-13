import { privateHistoryReadiness } from "@/lib/private-history-readiness";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { z } from "zod";
import { AppShell, PageHeader } from "@/components/AppShell";
import { HistoryBackLink } from "@/components/HistoryBackLink";
import {
  WorkoutHistoryList,
  WorkoutDetail,
  WorkoutTimeDialog,
  ConfirmWorkoutRemoval,
} from "@/components/WorkoutHistory";
import { TrainingSession } from "@/components/TrainingSession";
import { DataError } from "@/components/ui-kit";
import {
  useCompletedBulkTrainingSessions,
  useActiveBulkTrainingSession,
  deleteCompletedBulkTrainingSession,
  deleteLegacyBulkWorkout,
  discardBulkTrainingSession,
  correctCompletedBulkTrainingSet,
  correctCompletedBulkTrainingTime,
  repeatCompletedBulkTrainingSession,
  workoutHistoryInvalidationKeys,
  correctLegacyBulkWorkoutTime,
  repeatLegacyBulkWorkout,
} from "@/lib/bulk-training-sessions";
import { workoutHistory, previousSameWorkout, type HistoryWorkout } from "@/lib/workout-history";
import { iso } from "@/lib/calc";
import { developmentErrorDiagnostic, userFacingError } from "@/lib/network-errors";
import { refreshBulk, useActions, useAppData, useBulkMeta } from "@/lib/store";
import { useActiveTrainingPlan } from "@/lib/training-plans-query";
import { bulkPlanModeFor, useMemberships } from "@/lib/bulk-access";
import { mondayOf, resolveWeeklyWorkoutTarget } from "@/lib/goal-metrics";
import { useAuth } from "@/lib/auth";
import { historyDraftKey } from "@/lib/browser-data";
import { refreshWorkoutCompletion } from "@/lib/workout-completion-sync";
import { withStartupDeadline } from "@/lib/startup";
import {
  captureSourceScope,
  legacyWorkoutTodayKeys,
  refreshSourceReaders,
} from "@/lib/source-sync";
import { plannerKey, streakKey } from "@/lib/source-query-keys";

export const Route = createFileRoute("/_authenticated/bulk/training_/history")({
  validateSearch: z.object({
    session: z.string().uuid().optional(),
    legacy: z.string().optional(),
  }),
  head: () => ({ meta: [{ title: "Tempo" }] }),
  component: TrainingHistoryPage,
});

function TrainingHistoryPage() {
  const data = useAppData();
  const { bulkId } = useBulkMeta();
  const memberships = useMemberships();
  const mode = bulkPlanModeFor(memberships.data, bulkId);
  const plan = useActiveTrainingPlan(mode === "public" ? bulkId : null);
  const sessions = useCompletedBulkTrainingSessions(
    mode !== "none" ? bulkId : null,
    "2000-01-01",
    "2999-12-31",
  );
  const active = useActiveBulkTrainingSession(mode !== "none" ? bulkId : null);
  const { user } = useAuth();
  const { saveWorkout } = useActions();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [fixing, setFixing] = useState<HistoryWorkout | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const history = privateHistoryReadiness(sessions);
  const ready = history.ready && !!data && mode !== "none";
  const rows = useMemo(
    () => (ready ? workoutHistory(sessions.data!, data) : []),
    [sessions.data, data, ready],
  );
  const selected = rows.find(
    (row) =>
      (!!search.session && row.session?.id === search.session) ||
      (!!search.legacy && row.legacy?.date === search.legacy),
  );
  const hasSelection = !!(search.session || search.legacy);
  const act = async (
    action: (scope: ReturnType<typeof captureSourceScope>) => Promise<unknown>,
    sessionId?: string,
  ): Promise<boolean> => {
    if (busy.current || !bulkId) return false;
    const scope = captureSourceScope(queryClient, user?.id);
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      await action(scope);
      if (!scope.isCurrent()) return false;
      void refreshSourceReaders(
        queryClient,
        workoutHistoryInvalidationKeys(bulkId, sessionId),
        scope,
      );
      return true;
    } catch (cause) {
      developmentErrorDiagnostic("workout_history_action", cause);
      const details = cause as { code?: string; details?: string } | null;
      setError(
        details?.code === "55000" && details.details === "active_workout_exists"
          ? "Finish or discard your active workout before repeating this workout."
          : userFacingError(cause, "update this workout", { inputPreserved: true }),
      );
      return false;
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  const saveTime = async (row: HistoryWorkout, date: string, start: string, end: string) => {
    const ok = await act(async (scope) => {
      if (row.session) {
        await correctCompletedBulkTrainingTime(row.session.id, date, start, end);
        if (scope.userId && mondayOf(date) !== mondayOf(row.date))
          void refreshSourceReaders(queryClient, [streakKey(scope.userId)], scope);
      } else {
        await correctLegacyBulkWorkoutTime(row.date, date, start, end);
        if (!scope.isCurrent() || !bulkId) return;
        if (row.date !== date)
          void refreshSourceReaders(
            queryClient,
            legacyWorkoutTodayKeys(queryClient, bulkId, [row.date, date]),
            scope,
          );
        await refreshBulk();
      }
    }, row.session?.id);
    if (ok && row.legacy && hasSelection)
      await navigate({ to: "/bulk/training/history", search: { legacy: date }, replace: true });
    return ok;
  };
  return (
    <AppShell>
      {hasSelection ? (
        <HistoryBackLink
          fallback="/bulk/training/history"
          fallbackLabel="History"
          parentPath="/bulk/training/history"
          fallbackSearch={{}}
        />
      ) : (
        <HistoryBackLink
          fallback="/bulk/training"
          fallbackLabel="Training"
          originLabels={{ "/bulk/progress/strength": "Strength", "/bulk/training": "Training" }}
        />
      )}
      {!hasSelection ? <PageHeader title="Workout history" /> : null}
      {ready && history.message ? (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          {history.message}
        </p>
      ) : null}
      {history.error ? (
        <DataError
          message={userFacingError(history.error, "load your training history")}
          onRetry={() => void sessions.refetch()}
        />
      ) : !ready ? (
        <p role="status" className="rounded-2xl bg-card p-4 text-sm text-muted-foreground">
          {history.message || "Loading complete private history…"}
        </p>
      ) : hasSelection ? (
        selected ? (
          <WorkoutDetail
            key={selected.key}
            row={selected}
            previous={previousSameWorkout(selected, rows)}
            pending={pending}
            error={error}
            onRepeat={() =>
              void act(async (scope) => {
                const id = selected.session
                  ? await repeatCompletedBulkTrainingSession(selected.session.id, iso(new Date()))
                  : await repeatLegacyBulkWorkout(selected.date, iso(new Date()));
                if (scope.isCurrent())
                  await navigate({ to: "/bulk/workout/$sessionId", params: { sessionId: id } });
              })
            }
            onDelete={() =>
              void act(async (scope) => {
                if (selected.session) {
                  await deleteCompletedBulkTrainingSession(selected.session.id);
                  void refreshSourceReaders(
                    queryClient,
                    [
                      plannerKey(selected.session.bulkProfileId),
                      ...(scope.userId ? [streakKey(scope.userId)] : []),
                    ],
                    scope,
                  );
                } else {
                  await deleteLegacyBulkWorkout(selected.date);
                  if (!scope.isCurrent() || !bulkId) return;
                  void refreshSourceReaders(
                    queryClient,
                    legacyWorkoutTodayKeys(queryClient, bulkId, [selected.date]),
                    scope,
                  );
                  await refreshBulk();
                }
                if (!scope.isCurrent()) return;
                await navigate({ to: "/bulk/training/history", search: {}, replace: true });
              }, selected.session?.id)
            }
            onSaveSet={(set) =>
              act(
                () => correctCompletedBulkTrainingSet(selected.session!.id, set),
                selected.session!.id,
              )
            }
            onSaveTime={(date, start, end) => saveTime(selected, date, start, end)}
            legacyEditor={
              selected.legacy && user && bulkId ? (
                <TrainingSession
                  key={historyDraftKey(user.id, bulkId, selected.date)}
                  data={data!}
                  date={selected.date}
                  cacheKey={historyDraftKey(user.id, bulkId, selected.date)}
                  onSave={(workout, acknowledge) => {
                    const scope = captureSourceScope(queryClient, user.id);
                    return saveWorkout(workout, user.id, () => {
                      acknowledge();
                      if (workout.status !== data!.workouts[workout.date]?.status)
                        void refreshSourceReaders(
                          queryClient,
                          legacyWorkoutTodayKeys(queryClient, bulkId, [workout.date]),
                          scope,
                        );
                    });
                  }}
                  onRefreshSaved={async (isCurrent, restoreProjection) => {
                    if (!isCurrent()) return false;
                    if (restoreProjection)
                      await withStartupDeadline(refreshBulk(), "workout history");
                    return refreshWorkoutCompletion(
                      queryClient,
                      workoutHistoryInvalidationKeys(bulkId),
                      isCurrent,
                    );
                  }}
                />
              ) : null
            }
          />
        ) : (
          <div className="rounded-xl bg-card p-4">
            <p>Workout unavailable</p>
            <p className="mt-1 text-sm text-muted-foreground">It may have been deleted.</p>
            <Link
              to="/bulk/training/history"
              search={{}}
              className="inline-flex min-h-11 items-center text-primary"
            >
              Open workout history
            </Link>
          </div>
        )
      ) : (
        <>
          <WorkoutHistoryList
            rows={rows}
            today={iso(new Date())}
            expected={resolveWeeklyWorkoutTarget({
              weeklyWorkoutGoal: data!.targets.weeklyWorkoutGoal ?? null,
              activePlanDaysPerWeek: plan.data?.trainingDaysPerWeek ?? null,
              targetDaysPerWeek: data!.targets.trainingDaysPerWeek ?? null,
            })}
            planName={plan.data?.name}
            planId={plan.data?.id}
            planStartedAt={plan.data?.createdAt}
            active={active.data ?? null}
            pending={pending}
            onDiscard={() => setDiscardOpen(true)}
            onFixTime={setFixing}
          />
          {active.error ? (
            <DataError
              message={userFacingError(active.error, "load your unfinished workout")}
              onRetry={() => void active.refetch()}
            />
          ) : null}
          {error ? (
            <p role="alert" className="mt-3 text-sm text-danger">
              {error}
            </p>
          ) : null}
        </>
      )}
      {fixing ? (
        <WorkoutTimeDialog
          key={fixing.key}
          row={fixing}
          open
          onOpenChange={(open) => {
            if (!open) setFixing(null);
          }}
          pending={pending}
          error={error}
          onSave={(date, start, end) => saveTime(fixing, date, start, end)}
        />
      ) : null}
      <ConfirmWorkoutRemoval
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        pending={pending}
        discard
        onConfirm={() =>
          void act(async (scope) => {
            if (active.data) {
              await discardBulkTrainingSession(active.data.id);
              void refreshSourceReaders(
                queryClient,
                [plannerKey(active.data.bulkProfileId)],
                scope,
              );
            }
            if (scope.isCurrent()) setDiscardOpen(false);
          }, active.data?.id)
        }
      />
    </AppShell>
  );
}
