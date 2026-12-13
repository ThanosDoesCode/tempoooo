import { accountQueryFn } from "./auth";
import { matchesWorkoutCopy } from "./workout-plan-copy";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { developmentErrorDiagnostic, readRetryDelay, shouldRetryRead } from "@/lib/network-errors";
import { QUERY_PAGE_SIZE, readAllByKey } from "./query-pagination";
import type { TrainingPlanExercise } from "@/lib/training-plans";

export type WorkoutSummary = {
  id: string;
  title: string;
  exerciseCount: number;
  createdAt: string;
};
export type PrivateWorkout = {
  id: string;
  title: string;
  updatedAt: string;
  exercises: TrainingPlanExercise[];
};

export const workoutListKey = (userId: string | null, profileId: string | null) =>
  ["workout-templates", userId, profileId] as const;
export const workoutDetailKey = (
  userId: string | null,
  profileId: string | null,
  id: string | null,
) => ["workout-template", userId, profileId, id] as const;

export const myWorkoutsQueryOptions = (userId: string | null, profileId: string | null) =>
  queryOptions({
    queryKey: workoutListKey(userId, profileId),
    enabled: !!userId && !!profileId,
    queryFn: accountQueryFn(userId, async ({ signal }, check): Promise<WorkoutSummary[]> => {
      if (!userId || !profileId) return [];
      const rows = await readAllByKey(
        (cursor) => {
          check();
          let query = supabase
            .from("workout_templates")
            .select("id,title,created_at,workout_template_exercises(count)")
            .eq("bulk_profile_id", profileId)
            .eq("is_system", false)
            .eq("visibility", "private")
            .order("id")
            .limit(QUERY_PAGE_SIZE);
          if (cursor) query = query.gt("id", cursor);
          return signal ? query.abortSignal(signal) : query;
        },
        (row) => row.id,
      );
      return rows
        .map((row) => ({
          id: row.id,
          title: row.title,
          createdAt: row.created_at,
          exerciseCount: row.workout_template_exercises[0]?.count ?? 0,
        }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    }),
    staleTime: 30_000,
    retry: shouldRetryRead,
    retryDelay: readRetryDelay,
  });

export const workoutByIdQueryOptions = (
  userId: string | null,
  profileId: string | null,
  id: string | null,
) =>
  queryOptions({
    queryKey: workoutDetailKey(userId, profileId, id),
    enabled: !!userId && !!profileId && !!id,
    queryFn: accountQueryFn(userId, ({ signal }, check) =>
      fetchPrivateWorkout(userId, profileId, id, signal, check),
    ),
    staleTime: 0,
    retry: shouldRetryRead,
    retryDelay: readRetryDelay,
  });

/** Fresh owner-scoped read, shared by the library and snapshot bridge. */
export async function fetchPrivateWorkout(
  userId: string | null,
  profileId: string | null,
  id: string | null,
  signal?: AbortSignal,
  check = () => {},
): Promise<PrivateWorkout | null> {
  if (!userId || !profileId || !id) return null;
  const header = supabase
    .from("workout_templates")
    .select("id,title,updated_at")
    .eq("id", id)
    .eq("bulk_profile_id", profileId)
    .eq("is_system", false)
    .eq("visibility", "private");
  const { data: workout, error } = await (
    signal ? header.abortSignal(signal) : header
  ).maybeSingle();
  check();
  if (error) throw error;
  if (!workout) return null;
  const exercises = supabase
    .from("workout_template_exercises")
    .select(
      "id,exercise_id,source_system_exercise_id,exercise_name,exercise_order,sets,rep_min,rep_max,intended_unilateral_mode,notes,bulk_exercises!workout_template_exercises_exercise_id_fkey(supports_unilateral,is_bodyweight)",
    )
    .eq("workout_template_id", id)
    .order("exercise_order");
  const { data, error: exercisesError } = await (signal
    ? exercises.abortSignal(signal)
    : exercises);
  if (exercisesError) throw exercisesError;
  return {
    id: workout.id,
    title: workout.title,
    updatedAt: workout.updated_at,
    exercises: (data ?? []).map((row) => ({
      id: row.id,
      exerciseId: row.exercise_id,
      sourceSystemExerciseId: row.source_system_exercise_id,
      name: row.exercise_name,
      order: row.exercise_order,
      sets: row.sets,
      repMin: row.rep_min,
      repMax: row.rep_max,
      intendedUnilateralMode:
        row.intended_unilateral_mode as TrainingPlanExercise["intendedUnilateralMode"],
      notes: row.notes,
      supportsUnilateral: row.bulk_exercises?.supports_unilateral ?? false,
      isBodyweight: row.bulk_exercises?.is_bodyweight ?? false,
    })),
  };
}

export const useMyWorkouts = (user: string | null, profile: string | null) =>
  useQuery(myWorkoutsQueryOptions(user, profile));
export const usePrivateWorkout = (user: string | null, profile: string | null, id: string | null) =>
  useQuery(workoutByIdQueryOptions(user, profile, id));

export async function createWorkout(title: string, requestId: string): Promise<string> {
  const { data, error } = await supabase.rpc("create_workout_template", {
    _title: title.trim(),
    _request_id: requestId,
  });
  if (error) throw error;
  return data;
}

export async function saveWorkout(input: PrivateWorkout): Promise<string> {
  const { data, error } = await supabase.rpc("save_workout_template_exercises", {
    _template: input.id,
    _expected_updated_at: input.updatedAt,
    _title: input.title.trim(),
    _exercises: input.exercises.map((exercise) => ({
      exerciseId: exercise.exerciseId,
      sets: exercise.sets,
      repMin: exercise.repMin,
      repMax: exercise.repMax,
      executionMode: exercise.intendedUnilateralMode,
      notes: exercise.notes?.trim() || null,
    })),
  });
  if (error) {
    developmentErrorDiagnostic("save_workout_template", error);
    throw error;
  }
  return data;
}

export async function duplicateWorkout(id: string, requestId: string): Promise<string> {
  const { data, error } = await supabase.rpc("duplicate_workout_template", {
    _template_id: id,
    _request_id: requestId,
  });
  if (error) throw error;
  return data;
}

export async function deleteWorkout(id: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("delete_workout_template", { _template_id: id });
  if (error) throw error;
  return data;
}

/** Two existing RPCs, with one stable create ID and optimistic concurrency on every save.
 * A failed save leaves a visible empty private workout; retry completes that same row.
 */
export async function copyPlanDayToWorkout(
  userId: string,
  profileId: string,
  request: import("./workout-plan-copy").WorkoutCopyRequest,
): Promise<PrivateWorkout> {
  const id = await createWorkout(request.title, request.requestId);
  const current = await fetchPrivateWorkout(userId, profileId, id);
  if (!current) throw new Error("Could not load the new workout. Retry to finish copying it.");
  if (matchesWorkoutCopy(current, request)) return current;
  if (!request.expectedUpdatedAt) {
    if (current.exercises.length || current.title !== request.title)
      throw new Error("Workout changed on another device");
    request.expectedUpdatedAt = current.updatedAt;
  }
  try {
    await saveWorkout({
      ...current,
      title: request.title,
      exercises: request.exercises,
      updatedAt: request.expectedUpdatedAt,
    });
  } catch (cause) {
    // The write may have committed before its response was lost. Never overwrite a different edit.
    const stored = await fetchPrivateWorkout(userId, profileId, id).catch(() => null);
    if (stored && matchesWorkoutCopy(stored, request)) return stored;
    throw cause;
  }
  const saved = await fetchPrivateWorkout(userId, profileId, id);
  if (!saved || !matchesWorkoutCopy(saved, request))
    throw new Error("Could not verify the copied workout. Retry to finish copying it.");
  return saved;
}
