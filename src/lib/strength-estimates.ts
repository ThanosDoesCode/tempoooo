import type { RecordPerformance, SetEvidence, PersonalRecord } from "./personal-records.ts";
import { EXERCISES, orderedExerciseDefs, type AppData, type SplitType } from "./types.ts";
import type { UserTrainingPlan } from "./training-plans.ts";

/**
 * Default tracked lifts: the first exercise of each plan day (split), in the user's own order. This
 * is a derived default — the Strength screen lets the user override it, kept as a local preference.
 */
export function defaultTrackedLifts(data: AppData | UserTrainingPlan | null): string[] {
  const days =
    data && "days" in data && "id" in data
      ? [...data.days]
          .sort((a, b) => a.order - b.order)
          .map((day) =>
            [...day.exercises]
              .sort((a, b) => a.order - b.order)
              .filter((e) => !e.isBodyweight && e.repMin > 0 && e.repMax >= e.repMin)
              .map((e) => e.name),
          )
      : data && "targets" in data
        ? (Object.keys(EXERCISES) as SplitType[]).map((split) =>
            orderedExerciseDefs(data.targets, split)
              .filter((e) => e.loadKind !== "bodyweight")
              .map((e) => e.name),
          )
        : [];
  const names: string[] = [];
  for (const day of days) {
    const first = day.find((name) => !names.includes(name));
    if (first) names.push(first);
    if (names.length === 6) break;
  }
  return names;
}

export function trackedLiftCandidates(plan: UserTrainingPlan | null, records: PersonalRecord[]) {
  const fromPlan = [
    ...new Set(plan?.days.flatMap((day) => day.exercises.map((e) => e.name)) ?? []),
  ];
  const history = [
    ...new Set(
      records
        .filter((r) => r.performances.some((p) => p.load != null && p.load > 0))
        .map((r) => r.name),
    ),
  ].filter((name) => !fromPlan.includes(name));
  return { fromPlan, history };
}

export function resolveTrackedLifts(
  defaults: string[],
  override: string[] | null,
  available: string[],
) {
  return [...new Set(override ?? defaults)].filter((name) => available.includes(name));
}

export type EstimatedMaxPoint = {
  date: string;
  value: number;
  load: number;
  reps: number;
  evidence?: SetEvidence | undefined;
};

export type LiftEstimate = {
  record: PersonalRecord;
  /** Per-session estimated max, oldest first. Empty when no set has a logged load. */
  series: EstimatedMaxPoint[];
  current: number | null;
  best: EstimatedMaxPoint | null;
  supportingSet: EstimatedMaxPoint | null;
  /** The first estimate on/after the baseline date (plan start), else the earliest estimate. */
  baseline: number | null;
  baselineDate: string | null;
  changeKg: number | null;
  changePct: number | null;
  trend: "up" | "flat" | "down" | "insufficient";
};

/**
 * Epley one-rep-max estimate from a single set. This is a Progress *visualization* only — it does
 * not touch the authoritative PR/volume logic in personal-records / training.
 */
export const epleyEstimatedMax = (load: number, reps: number) => load * (1 + reps / 30);

/** Actual single rep, otherwise Epley within the explicitly supported range. */
export function estimatedSetMax(load: number | null, reps: number): number | null {
  if (
    load == null ||
    !Number.isFinite(load) ||
    load <= 0 ||
    !Number.isInteger(reps) ||
    reps < 1 ||
    reps > 10
  )
    return null;
  return reps === 1 ? load : epleyEstimatedMax(load, reps);
}
export function estimatedMaxPoints(record: PersonalRecord): EstimatedMaxPoint[] {
  if (record.isBodyweight || record.comparisonBasis?.includes("bodyweight")) return [];
  return record.performances.flatMap((p: RecordPerformance) => {
    const sets = p.sets ?? [{ ...p, workoutDate: p.date }];
    return sets.flatMap((s) => {
      const value = estimatedSetMax(s.load, s.reps);
      return value == null
        ? []
        : [
            {
              date: s.workoutDate,
              value,
              load: s.load!,
              reps: s.reps,
              evidence: "setId" in s ? (s as SetEvidence) : undefined,
            },
          ];
    });
  });
}
/** Best eligible estimate per source session, not merely its heaviest set. */
export function liftEstimate(record: PersonalRecord, baselineDate?: string | null): LiftEstimate {
  const sessions = new Map<string, EstimatedMaxPoint>();
  for (const point of estimatedMaxPoints(record)) {
    const key = point.evidence?.sessionId ?? point.date;
    const old = sessions.get(key);
    if (!old || point.value > old.value) sessions.set(key, point);
  }
  const series = [...sessions.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.evidence?.completedAt ?? "").localeCompare(b.evidence?.completedAt ?? "") ||
      (a.evidence?.sessionId ?? "").localeCompare(b.evidence?.sessionId ?? ""),
  );
  const best = [...series].sort((a, b) => b.value - a.value)[0] ?? null;
  const supportingSet = series.at(-1) ?? null;
  if (series.length === 0) {
    return {
      record,
      series,
      current: null,
      best,
      supportingSet,
      baseline: null,
      baselineDate: null,
      changeKg: null,
      changePct: null,
      trend: "insufficient",
    };
  }

  const current = series[series.length - 1]!.value;
  const basePoint =
    (baselineDate ? series.find((point) => point.date >= baselineDate) : undefined) ?? series[0]!;
  const baseline = basePoint.value;
  const changeKg = series.length >= 2 ? current - baseline : null;
  const changePct = changeKg != null && baseline > 0 ? (changeKg / baseline) * 100 : null;
  const trend: LiftEstimate["trend"] =
    changePct == null ? "insufficient" : changePct > 1 ? "up" : changePct < -1 ? "down" : "flat";

  return {
    record,
    series,
    current,
    best,
    supportingSet,
    baseline,
    baselineDate: basePoint.date,
    changeKg,
    changePct,
    trend,
  };
}
