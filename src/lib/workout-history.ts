import { progressRecordEvents } from "./strength-progress.ts";
import { addDays, format, parseISO, startOfWeek } from "date-fns";
import {
  completedSessionVolume,
  completedWorkingSets,
  sessionElapsedSeconds,
  type BulkTrainingSession,
} from "./bulk-training-session-domain.ts";
import {
  deriveLegacyPersonalRecords,
  derivePublicPersonalRecords,
  mergePersonalRecords,
} from "./personal-records.ts";
import { workoutDuration, workoutMetrics } from "./training.ts";
import { splitLabel, type AppData, type Workout } from "./types.ts";

export type HistoryWorkout = {
  key: string;
  name: string;
  planName: string;
  date: string;
  seconds: number | null;
  workingSets: number;
  warmups: number;
  volume: number | null;
  records: number;
  recordSets: string[];
  session?: BulkTrainingSession;
  legacy?: Workout;
};

export function workoutHistory(
  sessions: BulkTrainingSession[],
  data: AppData | null,
): HistoryWorkout[] {
  const rows: HistoryWorkout[] = [];
  for (const session of sessions) {
    if (
      session.status !== "completed" ||
      !session.completedAt ||
      !session.exercises.some((e) => e.sets.some((s) => s.isComplete))
    )
      continue;
    rows.push({
      key: session.id,
      name: session.workoutDayName,
      planName: session.planName,
      date: session.workoutDate,
      seconds: sessionElapsedSeconds(session.startedAt, 0, session.completedAt),
      workingSets: completedWorkingSets(session),
      warmups: session.exercises.reduce(
        (n, e) => n + e.sets.filter((s) => s.isComplete && s.setType === "warmup").length,
        0,
      ),
      volume: completedSessionVolume(session),
      records: 0,
      recordSets: [],
      session,
    });
  }
  for (const workout of Object.values(data?.workouts ?? {})) {
    if (
      workout.status === "draft" ||
      !workout.entries.some((e) => e.reps.some((r) => r != null && r > 0))
    )
      continue;
    const metrics = workoutMetrics(workout);
    rows.push({
      key: `legacy:${workout.date}`,
      name: splitLabel(workout.type),
      planName: "Original Tempo program",
      date: workout.date,
      seconds: workoutDuration(workout),
      workingSets: metrics.workingSets,
      warmups: 0,
      volume: metrics.volume,
      records: 0,
      recordSets: [],
      legacy: workout,
    });
  }
  rows.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.session?.completedAt ?? a.legacy?.completedAt ?? a.date).localeCompare(
        b.session?.completedAt ?? b.legacy?.completedAt ?? b.date,
      ) ||
      a.key.localeCompare(b.key),
  );
  const allRecords = mergePersonalRecords(
    derivePublicPersonalRecords(sessions),
    data ? deriveLegacyPersonalRecords(data) : [],
  );
  const events = progressRecordEvents(allRecords, { start: null, end: "9999-12-31" });
  const bySession = new Map(rows.map((row) => [row.key, row]));
  for (const event of events) {
    const evidence = event.performance.evidence;
    if (!evidence) continue;
    const row = bySession.get(evidence.sessionId);
    if (!row) continue;
    row.records++;
    if (event.kind === "volume") continue;
    let key = evidence.setId;
    if (row.legacy) {
      const entryIndex = Number(evidence.exerciseOccurrenceId.split(":").at(-1));
      const entry = row.legacy.entries[entryIndex];
      if (!entry) continue;
      key = legacyRecordSetKey(row.date, entry.exercise, evidence.setOrder - 1, entryIndex);
    }
    if (!row.recordSets.includes(key)) row.recordSets.push(key);
  }
  return rows.reverse();
}

export const legacyRecordSetKey = (date: string, exercise: string, index: number, entryIndex = 0) =>
  `legacy:${date}:${entryIndex}:${exercise}:${index}`;

/** Strength counts actual retained logs, not a gym checkbox left after deletion. */
export function recordedLegacyWorkouts(data: Pick<AppData, "workouts"> | null) {
  return Object.fromEntries(
    Object.entries(data?.workouts ?? {})
      .filter(
        ([, workout]) =>
          workout.status !== "draft" &&
          workout.entries.some((e) => e.reps.some((r) => r != null && r > 0)),
      )
      .map(([date, workout]) => [date, { date: workout.date, status: "completed" as const }]),
  );
}

export function groupWorkoutWeeks<T extends { date: string }>(rows: T[], today: string) {
  const current = format(startOfWeek(parseISO(today), { weekStartsOn: 1 }), "yyyy-MM-dd");
  const last = format(addDays(parseISO(current), -7), "yyyy-MM-dd");
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = format(startOfWeek(parseISO(row.date), { weekStartsOn: 1 }), "yyyy-MM-dd");
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([start, workouts]) => ({
      start,
      workouts,
      label: `${start === current ? "This week · " : start === last ? "Last week · " : ""}${format(parseISO(start), "d MMM")} to ${format(addDays(parseISO(start), 6), "d MMM")}`,
    }));
}

export function previousSameWorkout(row: HistoryWorkout, rows: HistoryWorkout[]) {
  const index = rows.findIndex((r) => r.key === row.key);
  return (
    rows
      .slice(index + 1)
      .find((other) =>
        row.session && other.session
          ? row.session.trainingPlanId != null &&
            row.session.trainingPlanId === other.session.trainingPlanId &&
            row.session.workoutDayOrder === other.session.workoutDayOrder
          : row.legacy && other.legacy
            ? row.legacy.type === other.legacy.type
            : false,
      ) ?? null
  );
}

export function historyDuration(seconds: number | null) {
  if (seconds == null) return "Time unavailable";
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} m` : `${minutes} min`;
}

/** Header presentation only; read the actual saved timestamps, including legacy sessions. */
export function workoutDetailDuration(row: HistoryWorkout) {
  const start = row.session?.startedAt ?? row.legacy?.startedAt;
  const end = row.session?.completedAt ?? row.legacy?.completedAt;
  const seconds = start && end ? (+new Date(end) - +new Date(start)) / 1000 : null;
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return historyDuration(null);
  const minutes = Math.max(1, Math.round(seconds / 60));
  return seconds < 3600 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function localTimestampInput(timestamp: string) {
  const date = new Date(timestamp);
  return timestamp && Number.isFinite(+date) ? format(date, "yyyy-MM-dd'T'HH:mm") : "";
}

export function validateWorkoutTimes(date: string, start: string, end: string) {
  const a = new Date(start),
    b = new Date(end);
  if (
    !date ||
    start.slice(0, 10) !== date ||
    !Number.isFinite(+a) ||
    !Number.isFinite(+b) ||
    +b <= +a
  )
    return "Choose a start on the workout date and an end after the start.";
  return null;
}
