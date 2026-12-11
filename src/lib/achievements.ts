import {
  ACHIEVEMENTS,
  type AchievementDefinition,
  type AchievementMetric,
} from "./achievement-catalogue.ts";
import { countWorkoutsInRange, type CompletedWorkoutRecord } from "./goal-metrics.ts";
import { groupWorkoutWeeks } from "./workout-history.ts";
import { eligiblePrivateActivities } from "./endurance-records.ts";
import { runningPeriodStats, cyclingPeriodStats } from "./endurance-progress.ts";
import type { Activity } from "./challenge.ts";

export type MilestoneEvidence = {
  scope: string;
  sourceId?: string;
  values: Partial<Record<AchievementMetric, number>>;
  /** Recorded dates in currently eligible history, never artificial unlock timestamps. */
  dates: Partial<Record<string, string>>;
};
export type AchievementSource =
  | { state: "ready"; evidence: MilestoneEvidence; message: string }
  | { state: "loading" | "offline" | "not-ready" | "error" | "unavailable"; message: string };
export type Achievement = AchievementDefinition & {
  state: "unlocked" | "locked" | "unavailable";
  progress: number | null;
  percent: number | null;
  scope: string;
  recordedDate: string | null;
  reason: string;
};

export function strengthMilestoneEvidence(
  records: readonly CompletedWorkoutRecord[],
  asOf: string,
): MilestoneEvidence {
  // Already canonical identities/eligibility; this is a projection, not a second completion policy.
  const eligible = [
    ...new Map(records.filter((r) => r.workoutDate <= asOf).map((r) => [r.key, r])).values(),
  ].sort((a, b) => a.workoutDate.localeCompare(b.workoutDate) || a.key.localeCompare(b.key));
  const weeks = groupWorkoutWeeks(
    eligible.map((r) => ({ ...r, date: r.workoutDate })),
    asOf,
  ).sort((a, b) => a.start.localeCompare(b.start));
  const values = {
    workouts: countWorkoutsInRange(eligible, "0001-01-01", asOf),
    activeWeeks: weeks.length,
  };
  const dates: MilestoneEvidence["dates"] = {};
  for (const definition of ACHIEVEMENTS) {
    const date =
      definition.metric === "workouts"
        ? eligible[definition.threshold - 1]?.workoutDate
        : definition.metric === "activeWeeks"
          ? weeks[definition.threshold - 1]?.workouts[0]?.workoutDate
          : undefined;
    if (date) dates[definition.id] = date;
  }
  return {
    scope: `Recorded workout history through ${asOf}, including supported Legacy logs`,
    values,
    dates,
  };
}

export function enduranceMilestoneEvidence(
  activities: Activity[],
  userId: string,
  range: { start: string; end: string },
  challengeId: string,
): MilestoneEvidence {
  const rows = eligiblePrivateActivities(activities, userId, range).sort(
    (a, b) => a.activity_date.localeCompare(b.activity_date) || a.id.localeCompare(b.id),
  );
  const run = runningPeriodStats(rows, userId, range),
    ride = cyclingPeriodStats(rows, userId, range);
  // The persisted raw-distance precision is 0.01 km. Avoid floating-point threshold misses.
  const values = {
    runs: run.runs,
    rides: ride.rides,
    runKm: Number(run.distanceKm.toFixed(2)),
    rideKm: Number(ride.distanceKm.toFixed(2)),
  };
  const dates: MilestoneEvidence["dates"] = {};
  for (const [kind, countMetric, distanceMetric] of [
    ["run", "runs", "runKm"],
    ["cycle", "rides", "rideKm"],
  ] as const) {
    let count = 0,
      cents = 0;
    const definitions = ACHIEVEMENTS.filter(
      (d) => d.metric === countMetric || d.metric === distanceMetric,
    );
    for (const row of rows.filter((a) => a.activity_type === kind)) {
      count++;
      cents += Math.round(Number(row.distance_km) * 100);
      for (const d of definitions)
        if (
          !dates[d.id] &&
          (d.metric === countMetric ? count >= d.threshold : cents >= d.threshold * 100)
        )
          dates[d.id] = row.activity_date;
    }
  }
  return {
    scope: `Current Challenge · ${range.start}–${range.end} · raw recorded distance, not lifetime`,
    sourceId: challengeId,
    values,
    dates,
  };
}

export function deriveAchievements(sources: {
  strength: AchievementSource;
  endurance: AchievementSource;
}) {
  const items: Achievement[] = ACHIEVEMENTS.map((definition) => {
    const source =
      definition.category === "running" || definition.category === "cycling"
        ? sources.endurance
        : sources.strength;
    const unsupported = definition.metric === "longestTrainingStreak";
    const progress =
      !unsupported && source.state === "ready"
        ? source.evidence.values[definition.metric]
        : undefined;
    const valid = typeof progress === "number" && Number.isFinite(progress) && progress >= 0;
    const unlocked = valid && progress >= definition.threshold;
    return {
      ...definition,
      state: !valid ? "unavailable" : unlocked ? "unlocked" : "locked",
      progress: valid ? progress : null,
      percent: valid ? Math.min(100, (progress / definition.threshold) * 100) : null,
      scope: unsupported
        ? "Historical training-only weekly streak"
        : source.state === "ready"
          ? source.evidence.scope
          : source.message,
      recordedDate:
        unlocked && source.state === "ready"
          ? (source.evidence.dates[definition.id] ?? null)
          : null,
      reason: unsupported
        ? "Training-only longest streak is unavailable. Tempo’s composite streak also includes nutrition and Challenge results."
        : valid
          ? ""
          : source.message || "Complete evidence is unavailable.",
    };
  });
  const supported = items.filter((a) => a.metric !== "longestTrainingStreak");
  const complete = supported.every((a) => a.state !== "unavailable");
  const unlocked = items.filter((a) => a.state === "unlocked").length;
  return {
    items,
    summary: complete
      ? {
          unlocked,
          total: supported.length,
          percent: Math.round((unlocked / supported.length) * 100),
          unsupported: items.length - supported.length,
        }
      : null,
  };
}

export function nextAchievement(items: readonly Achievement[]) {
  return (
    items
      .filter((a) => a.state === "locked")
      .sort((a, b) => a.threshold - b.threshold || a.id.localeCompare(b.id))[0] ?? null
  );
}
