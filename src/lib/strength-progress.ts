import {
  mergePersonalRecords,
  personalRecordImprovements,
  performanceOrder,
  recordComparisonBaseline,
  type PersonalRecord,
  type RecordPerformance,
} from "./personal-records.ts";
import { liftEstimate } from "./strength-estimates.ts";
import { inProgressRange, type ProgressRange } from "./progress-period.ts";

/** Presentation comparisons only; authoritative PR detection and Epley are unchanged. */
export function strengthProgress(record: PersonalRecord, range: ProgressRange) {
  const performances = record.performances
    .filter((p) => inProgressRange(p.date, range))
    .sort(performanceOrder);
  const latest = performances.at(-1) ?? null;
  // The existing reader separates unilateral sides and gives one working performance per session.
  // Require identical reps and known external loads. Never present bodyweight changes as lifted kg.
  const baseline =
    latest && !record.isBodyweight && latest.load != null
      ? (performances.find(
          (p) =>
            p.reps === latest.reps &&
            p.load != null &&
            (p.evidence && latest.evidence
              ? p.evidence.sessionId !== latest.evidence.sessionId
              : p.date !== latest.date),
        ) ?? null)
      : null;
  const changeKg = baseline && latest ? latest.load! - baseline.load! : null;
  return {
    latest,
    baseline,
    changeKg,
    sessions: new Set(performances.map((p) => p.evidence?.sessionId ?? p.date)).size,
    estimate: liftEstimate({ ...record, performances }),
    improved: changeKg != null && changeKg > 0,
  };
}
export function workingPerformanceLabel(record: PersonalRecord, p: RecordPerformance | null) {
  if (!p) return "No data yet";
  const load = p.load?.toLocaleString("en-GB", { maximumFractionDigits: 2 });
  const value = record.isBodyweight
    ? record.comparisonBasis === "legacy-effective-bodyweight" && p.load != null
      ? `${load} kg effective load`
      : p.load
        ? `${load} kg recorded · bodyweight basis unverified`
        : "Bodyweight"
    : load != null
      ? `${load} kg`
      : "Load not recorded";
  return `${value} × ${p.reps}${record.side ? ` · ${record.side}` : ""}`;
}
export type ProgressRecordEvent = ReturnType<typeof personalRecordImprovements>[number] & {
  id: string;
};
/** Replay the existing chronological PR comparisons; filter events only AFTER lifetime detection. */
export function progressRecordEvents(
  records: PersonalRecord[],
  range: ProgressRange,
): ProgressRecordEvent[] {
  return records
    .flatMap((record) => {
      let previous: PersonalRecord[] = [];
      const events: ProgressRecordEvent[] = [];
      const batches = new Map<string, RecordPerformance[]>();
      for (const p of [...record.performances].sort(performanceOrder)) {
        const key = p.evidence?.sessionId ?? p.date;
        batches.set(key, [...(batches.get(key) ?? []), p]);
      }
      for (const [session, performances] of batches) {
        const next = mergePersonalRecords(previous, [{ ...record, performances }]);
        for (const event of personalRecordImprovements(previous, next)) {
          if (inProgressRange(event.performance.date, range))
            events.push({
              ...event,
              id: `${record.key}:${session}:${event.kind}:${event.performance.load}:${event.performance.evidence?.setId ?? "adapter"}`,
            });
        }
        previous = next.map(recordComparisonBaseline);
      }
      return events;
    })
    .sort(
      (a, b) => b.performance.date.localeCompare(a.performance.date) || a.id.localeCompare(b.id),
    );
}

export function trainingAdherence(
  workouts: { workoutDate: string }[],
  range: ProgressRange,
  weeklyGoal: number | null,
) {
  const completed = workouts.filter((workout) =>
    inProgressRange(workout.workoutDate, range),
  ).length;
  // The model has no historical weekly-goal schedule. Never extrapolate it across All time.
  const days = range.start
    ? Math.round((Date.parse(range.end) - Date.parse(range.start)) / 86400000) + 1
    : null;
  const planned =
    days != null && weeklyGoal != null && weeklyGoal > 0
      ? Math.round((days * weeklyGoal) / 7)
      : null;
  return {
    completed,
    planned,
    percentage: planned ? Math.round((completed / planned) * 100) : null,
  };
}
