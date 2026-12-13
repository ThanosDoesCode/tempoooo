import { PageSkeleton } from "@/components/PageSkeleton";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { addDays, format, parseISO } from "date-fns";
import { useMemo, useRef, useState } from "react";
import { NavRows } from "@/components/NavRows";
import { AppShell, PageHeader } from "@/components/AppShell";
import { TempoDatePicker } from "@/components/TempoDateTimePicker";
import { HistoryBackLink } from "@/components/HistoryBackLink";
import { TrainingSession } from "@/components/TrainingSession";
import { TrainingPlanOverview } from "@/components/TrainingPlanSetup";
import { iso } from "@/lib/calc";
import { useAuth } from "@/lib/auth";
import {
  captureSourceScope,
  legacyWorkoutTodayKeys,
  refreshSourceReaders,
} from "@/lib/source-sync";
import { useActions, useAppData, useBulkMeta } from "@/lib/store";
import { useActiveTrainingPlan } from "@/lib/training-plans-query";
import { Card, DataError, PendingLabel } from "@/components/ui-kit";
import { userFacingError } from "@/lib/network-errors";
import {
  startBulkTrainingSession,
  useActiveBulkTrainingSession,
  useCompletedSessionDates,
} from "@/lib/bulk-training-sessions";
import {
  collectCompletedWorkouts,
  countWorkoutsInRange,
  formatWorkoutProgress,
  mondayOf,
  resolveWeeklyWorkoutTarget,
} from "@/lib/goal-metrics";
import { Button } from "@/components/ui/button";
import { useBulkProgressionTargets } from "@/lib/bulk-progression-query";
import { bulkPlanModeFor, useMemberships } from "@/lib/bulk-access";

export const Route = createFileRoute("/_authenticated/bulk/training")({
  head: () => ({
    meta: [
      { title: "Tempo" },
      {
        name: "description",
        content: "Log sets, reps and weights with last session's numbers side by side.",
      },
      { property: "og:title", content: "Tempo" },
      {
        property: "og:description",
        content: "Exercise logging with progression status and strength history graphs.",
      },
    ],
  }),
  component: TrainingPage,
});

function TrainingPage() {
  const data = useAppData();
  const { user } = useAuth();
  const { bulkId, role } = useBulkMeta();
  const memberships = useMemberships();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const planMode = bulkPlanModeFor(memberships.data, bulkId);
  const usesPlanSetup = planMode === "public";
  const activePlan = useActiveTrainingPlan(usesPlanSetup ? bulkId : null);
  const { saveWorkout, saveTargets } = useActions();
  const today = iso(new Date());
  const [date, setDate] = useState(today);
  const starting = useRef(false);
  const [startingDayId, setStartingDayId] = useState<string | null>(null);
  const activeSession = useActiveBulkTrainingSession(usesPlanSetup ? bulkId : null);
  const weekStart = mondayOf(today);
  const weekEnd = iso(addDays(parseISO(weekStart), 6));
  const weekSessions = useCompletedSessionDates(usesPlanSetup ? bulkId : null, weekStart, weekEnd);
  const weekMetrics = useMemo(() => {
    if (!weekSessions.data) return null;
    const records = collectCompletedWorkouts({
      sessions: weekSessions.data,
      legacyWorkouts: data?.workouts ?? null,
      legacyDays: data?.days ?? null,
    });
    const target = resolveWeeklyWorkoutTarget({
      weeklyWorkoutGoal: data?.targets.weeklyWorkoutGoal ?? null,
      activePlanDaysPerWeek: activePlan.data?.trainingDaysPerWeek ?? null,
      targetDaysPerWeek: data?.targets.trainingDaysPerWeek ?? null,
    });
    return {
      progress: formatWorkoutProgress(countWorkoutsInRange(records, weekStart, weekEnd), target),
      completedDayIds: new Set(
        weekSessions.data.flatMap((session) => (session.planDayId ? [session.planDayId] : [])),
      ),
    };
  }, [weekSessions.data, data, activePlan.data, weekStart, weekEnd]);
  const progressionInputs = useMemo(
    () =>
      activePlan.data?.days.flatMap((day) =>
        day.exercises.map((exercise) => ({
          planExerciseId: exercise.id,
          exerciseId: exercise.exerciseId,
          executionMode: exercise.intendedUnilateralMode,
          isBodyweight: exercise.isBodyweight,
          targetSets: exercise.sets,
          repMin: exercise.repMin,
          repMax: exercise.repMax,
        })),
      ) ?? [],
    [activePlan.data],
  );
  const progression = useBulkProgressionTargets(
    usesPlanSetup ? bulkId : null,
    progressionInputs,
    activePlan.data?.updatedAt ?? "none",
  );

  if (planMode === "none") {
    return (
      <AppShell>
        <PageSkeleton />
      </AppShell>
    );
  }

  async function startWorkout(planDayId: string) {
    if (starting.current || activeSession.isLoading || activeSession.error) return;
    if (activeSession.data) {
      await navigate({
        to: "/bulk/workout/$sessionId",
        params: { sessionId: activeSession.data.id },
      });
      return;
    }
    starting.current = true;
    setStartingDayId(planDayId);
    try {
      const sessionId = await startBulkTrainingSession(planDayId);
      await queryClient.invalidateQueries({ queryKey: ["bulk-training-session"] });
      await navigate({ to: "/bulk/workout/$sessionId", params: { sessionId } });
    } catch (error) {
      const message = userFacingError(error, "start your workout");
      const { toast } = await import("sonner");
      toast.error(message);
    } finally {
      starting.current = false;
      setStartingDayId(null);
    }
  }
  return (
    <AppShell>
      {usesPlanSetup ? (
        <HistoryBackLink fallback="/bulk" fallbackLabel="Today" />
      ) : (
        <PageHeader
          title="Training"
          backTo="/bulk"
          backLabel="Today"
          subtitle={format(parseISO(date), "EEEE, d MMMM")}
        />
      )}
      {usesPlanSetup && activeSession.isLoading ? (
        <div className="mb-3 h-20 motion-safe:animate-pulse rounded-2xl bg-card" />
      ) : activeSession.data ? (
        <Card className="mb-[14px] space-y-[14px] border-primary/40 bg-primary/10">
          <p className="text-sm font-medium text-primary">Workout in progress</p>
          <p className="mt-1 text-xl font-semibold">{activeSession.data.workoutDayName}</p>
          <p className="text-xs text-muted-foreground">{activeSession.data.planName}</p>
          <Button asChild className="h-[54px] w-full rounded-[16px]">
            <Link to="/bulk/workout/$sessionId" params={{ sessionId: activeSession.data.id }}>
              Resume workout
            </Link>
          </Button>
        </Card>
      ) : null}
      {usesPlanSetup && activeSession.error ? (
        <DataError
          message={userFacingError(activeSession.error, "check your active workout")}
          onRetry={() => void activeSession.refetch()}
        />
      ) : null}
      {!usesPlanSetup ? (
        <label className="mb-3 flex items-center justify-between gap-3 text-xs text-muted-foreground">
          Training date
          <TempoDatePicker
            label="Training date"
            value={date}
            max={today}
            onChange={(value) => {
              if (value && value <= today) setDate(value);
            }}
            className="min-h-11 min-w-0 rounded-xl border border-input bg-elevated px-3 text-base outline-none focus:border-ring"
          />
        </label>
      ) : null}
      <div>
        {usesPlanSetup && activePlan.isLoading ? (
          <div className="h-48 motion-safe:animate-pulse rounded-2xl bg-card" />
        ) : usesPlanSetup && activePlan.error ? (
          <DataError
            message={userFacingError(activePlan.error, "load your training plan")}
            onRetry={() => void activePlan.refetch()}
          />
        ) : usesPlanSetup && activePlan.data ? (
          <TrainingPlanOverview
            plan={activePlan.data}
            onStart={(dayId) => void startWorkout(dayId)}
            startingDayId={startingDayId}
            workoutActive={!!activeSession.data || activeSession.isLoading || !!activeSession.error}
            progression={progression.data ?? {}}
            completedDayIds={weekMetrics?.completedDayIds}
            weekProgress={weekMetrics?.progress ?? null}
          />
        ) : usesPlanSetup && data ? (
          <Card className="py-8 text-center">
            <h2 className="font-semibold">Set up your training schedule</h2>
            <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
              Configure your training schedule to start tracking your workouts.
            </p>
            <Button asChild className="mt-4 min-h-11">
              <Link to="/bulk/training/more">Plan and setup</Link>
            </Button>
          </Card>
        ) : planMode === "legacy" && data && bulkId && user ? (
          <TrainingSession
            key={`${user.id}:${bulkId}:${date}`}
            data={data}
            date={date}
            cacheKey={`training-draft:${user.id}:${bulkId}:${date}`}
            onSave={(workout, acknowledge) => {
              const scope = captureSourceScope(queryClient, user.id);
              const changedStatus = workout.status !== data.workouts[workout.date]?.status;
              return saveWorkout(workout, user.id, () => {
                acknowledge();
                if (changedStatus)
                  void refreshSourceReaders(
                    queryClient,
                    legacyWorkoutTodayKeys(queryClient, bulkId, [workout.date]),
                    scope,
                  );
              });
            }}
            onSaveSetupNote={async (exercise, note) => {
              const notes = { ...(data.targets.exerciseSetupNotes ?? {}) };
              if (note) notes[exercise] = note;
              else delete notes[exercise];
              await saveTargets({ ...data.targets, exerciseSetupNotes: notes });
            }}
            onReorderExercises={async (split, exerciseNames) => {
              await saveTargets({
                ...data.targets,
                legacyExerciseOrder: {
                  ...(data.targets.legacyExerciseOrder ?? {}),
                  [split]: exerciseNames,
                },
              });
            }}
            onRemoveExercise={async (split, exerciseName, nextWorkout) => {
              const definitions = data.targets.legacyExerciseDefinitions?.[split] ?? [];
              await saveWorkout(nextWorkout, user.id);
              await saveTargets({
                ...data.targets,
                legacyExerciseDefinitions: {
                  ...(data.targets.legacyExerciseDefinitions ?? {}),
                  [split]: definitions.filter((exercise) => exercise.name !== exerciseName),
                },
                legacyExerciseOrder: {
                  ...(data.targets.legacyExerciseOrder ?? {}),
                  [split]: (data.targets.legacyExerciseOrder?.[split] ?? []).filter(
                    (name) => name !== exerciseName,
                  ),
                },
              });
            }}
            readOnly={role === "viewer"}
          />
        ) : (
          <PageSkeleton />
        )}
      </div>
      {usesPlanSetup ? (
        <div className="mt-[14px]">
          <NavRows
            rows={[
              {
                to: "/bulk/training/workouts",
                label: "My workouts",
                hint: "Your reusable workouts",
              },
              {
                to: "/bulk/training/more",
                label: "Plan and setup",
                hint: "Your training schedule",
              },
              { to: "/bulk/training/history", label: "Past workouts", hint: "Completed sessions" },
              { to: "/bulk/prs", label: "Personal records", hint: "Your best performances" },
            ]}
          />
        </div>
      ) : null}
    </AppShell>
  );
}
