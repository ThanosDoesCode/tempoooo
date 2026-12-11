import { estimatedMaxPoints } from "./strength-estimates.ts";
import type { BulkTrainingSession } from "./bulk-training-session-domain.ts";
import type { AppData } from "./types.ts";
import {
  effectiveLoad,
  exerciseMetrics,
  isBodyweight,
  isWorkingRep,
  volumeMultiplier,
} from "./training.ts";

/** Provenance is private. Legacy IDs identify JSON positions, not immutable source rows. */
export type SetEvidence = {
  sourceKind: "normalized" | "legacy";
  sessionId: string;
  exerciseOccurrenceId: string;
  setId: string;
  setOrder: number;
  exerciseId: string | null;
  workoutDate: string;
  completedAt: string | null;
  executionMode: "bilateral" | "unilateral";
  side: "left" | "right" | null;
  isBodyweight: boolean;
  bodyweight: number | null;
  load: number | null;
  reps: number;
  setType: "normal" | "failure" | "drop";
  isExtra: boolean;
  comparisonBasis: string;
  volumeBasis: string;
};
export type RecordPerformance = {
  date: string;
  load: number | null;
  reps: number;
  repLoad: number | null;
  repCount: number;
  volume: number | null;
  bodyweight: number | null;
  /** Optional only for older presentation adapters; canonical readers always populate these. */
  sets?: SetEvidence[];
  evidence?: SetEvidence;
};
export type PersonalRecord = {
  key: string;
  exerciseId: string | null;
  name: string;
  side: "left" | "right" | null;
  isBodyweight: boolean;
  comparisonBasis?: string;
  volumeBasis?: string;
  identity?: string | undefined;
  performances: RecordPerformance[];
  bestWeight: RecordPerformance | null;
  bestReps: RecordPerformance | null;
  bestVolume: RecordPerformance | null;
  repsAtLoad?: RecordPerformance[];
};
const validLoad = (n: number | null): n is number => n != null && Number.isFinite(n) && n >= 0;
/** Exact historical name identity, not a display alias or fuzzy search key. */
export const personalRecordNameKey = (name: string) => name.normalize("NFC").trim();
const basis = (r: PersonalRecord) => r.comparisonBasis ?? "recorded-external";
const compatibleRecordKey = (r: PersonalRecord) =>
  `${r.exerciseId ?? r.identity ?? (personalRecordNameKey(r.name) ? `name:${personalRecordNameKey(r.name)}` : `unidentified:${r.key}`)}:${r.side ?? "bilateral"}:${basis(r)}:${r.volumeBasis ?? "recorded"}`;
export const recordBasisLabel = (record: PersonalRecord) => {
  const b = basis(record);
  if (b === "legacy-effective-bodyweight") return "Legacy effective load · separate history";
  if (b === "normalized-bodyweight-unknown")
    return "Bodyweight load meaning unverified · separate history";
  if (b === "legacy-dumbbell-pair") return "Legacy recorded load · pair-volume convention";
  if (b === "legacy-recorded") return "Legacy recorded load · separate convention";
  return "Recorded external load";
};

export function setPerformance(set: SetEvidence): RecordPerformance {
  return {
    date: set.workoutDate,
    load: set.load,
    reps: set.reps,
    repLoad: set.load,
    repCount: set.reps,
    volume: null,
    bodyweight: set.bodyweight,
    evidence: set,
    sets: [set],
  };
}
export function recordSets(record: PersonalRecord): RecordPerformance[] {
  return record.performances.flatMap((p) => (p.sets ? p.sets.map(setPerformance) : [p]));
}
export function performanceOrder(a: RecordPerformance, b: RecordPerformance) {
  return (
    a.date.localeCompare(b.date) ||
    (a.evidence?.completedAt ?? "").localeCompare(b.evidence?.completedAt ?? "") ||
    (a.evidence?.sessionId ?? "").localeCompare(b.evidence?.sessionId ?? "") ||
    (a.evidence?.exerciseOccurrenceId ?? "").localeCompare(
      b.evidence?.exerciseOccurrenceId ?? "",
    ) ||
    (a.evidence?.setOrder ?? 0) - (b.evidence?.setOrder ?? 0) ||
    (a.evidence?.setId ?? "").localeCompare(b.evidence?.setId ?? "")
  );
}
/** Compatibility summaries are derived from the same complete set evidence, not a second engine. */
function summarize(record: PersonalRecord, performances: RecordPerformance[]): PersonalRecord {
  const unique = new Map<string, RecordPerformance>();
  for (const [i, p] of performances.entries()) {
    const e = p.evidence;
    unique.set(e ? `${e.sourceKind}:${e.sessionId}:${e.exerciseOccurrenceId}` : `adapter:${i}`, p);
  }
  const byDate = [...unique.values()].sort((a, b) => -performanceOrder(a, b));
  const sets = byDate.flatMap((p) => (p.sets ? p.sets.map(setPerformance) : [p]));
  const loaded = sets.filter((p) => validLoad(p.load));
  const external = !record.isBodyweight && !basis(record).includes("bodyweight");
  const repsAtLoad = new Map<number, RecordPerformance>();
  for (const p of loaded.sort(performanceOrder)) {
    const previous = repsAtLoad.get(p.load!);
    if (!previous || p.reps > previous.reps) repsAtLoad.set(p.load!, p);
  }
  return {
    ...record,
    performances: byDate,
    bestWeight: external
      ? ([...loaded].sort(
          (a, b) => b.load! - a.load! || b.reps - a.reps || performanceOrder(a, b),
        )[0] ?? null)
      : null,
    bestReps:
      [...sets].sort(
        (a, b) =>
          b.repCount - a.repCount ||
          (b.repLoad ?? -1) - (a.repLoad ?? -1) ||
          performanceOrder(a, b),
      )[0] ?? null,
    repsAtLoad: external ? [...repsAtLoad.values()].sort((a, b) => b.load! - a.load!) : [],
    bestVolume:
      byDate
        .filter((p) => p.volume != null)
        .sort((a, b) => b.volume! - a.volume! || performanceOrder(a, b))[0] ?? null,
  };
}

/** Never bind deleted normalized IDs to a new exercise through a same-name guess. */
export function mergePersonalRecords(
  normalized: PersonalRecord[],
  legacy: PersonalRecord[],
): PersonalRecord[] {
  const grouped = new Map<string, PersonalRecord>();
  const all = [...normalized, ...legacy];
  for (const record of [...all.filter((r) => r.exerciseId), ...all.filter((r) => !r.exerciseId)]) {
    let key = compatibleRecordKey(record);
    if (
      !record.exerciseId &&
      !record.identity &&
      personalRecordNameKey(record.name) &&
      !grouped.has(key)
    ) {
      const matches = [...grouped.entries()].filter(
        ([, r]) =>
          !r.identity &&
          r.side === record.side &&
          basis(r) === basis(record) &&
          r.volumeBasis === record.volumeBasis &&
          personalRecordNameKey(r.name) === personalRecordNameKey(record.name),
      );
      if (matches.length === 1) key = matches[0]![0];
    }
    const existing = grouped.get(key);
    if (existing) existing.performances.push(...record.performances);
    else grouped.set(key, { ...record, performances: [...record.performances] });
  }
  return [...grouped.values()]
    .map((r) => summarize(r, r.performances))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/** A first measurement is a baseline. Each metric compares best session evidence with prior history. */
export function personalRecordImprovements(before: PersonalRecord[], after: PersonalRecord[]) {
  return after.flatMap((record) => {
    const previous = before.find((r) => compatibleRecordKey(r) === compatibleRecordKey(record));
    const result: {
      record: PersonalRecord;
      kind: "weight" | "reps" | "volume" | "estimate";
      performance: RecordPerformance;
    }[] = [];
    if (!previous?.performances.length) return result;
    if (
      record.bestWeight &&
      previous.bestWeight &&
      record.bestWeight.load! > previous.bestWeight.load!
    )
      result.push({ record, kind: "weight", performance: record.bestWeight });
    const oldReps = new Map(
      (previous.repsAtLoad ?? recordSets(previous))
        .filter((p) => validLoad(p.load))
        .map((p) => [p.load!, p]),
    );
    for (const p of record.repsAtLoad ?? recordSets(record)) {
      const old = p.load == null ? undefined : oldReps.get(p.load);
      if (old && p.reps > old.reps) result.push({ record, kind: "reps", performance: p });
    }
    if (
      record.bestVolume &&
      previous.bestVolume &&
      record.bestVolume.volume! > previous.bestVolume.volume!
    )
      result.push({ record, kind: "volume", performance: record.bestVolume });
    const oldEstimate = Math.max(0, ...estimatedMaxPoints(previous).map((p) => p.value));
    const bestEstimate = estimatedMaxPoints(record).sort((a, b) => b.value - a.value)[0];
    if (oldEstimate > 0 && bestEstimate && bestEstimate.value > oldEstimate)
      result.push({
        record,
        kind: "estimate",
        performance: bestEstimate.evidence
          ? setPerformance(bestEstimate.evidence)
          : {
              ...record.bestReps!,
              date: bestEstimate.date,
              load: bestEstimate.load,
              reps: bestEstimate.reps,
            },
      });
    return result;
  });
}

export function derivePublicPersonalRecords(sessions: BulkTrainingSession[]): PersonalRecord[] {
  const records: PersonalRecord[] = [];
  for (const session of sessions) {
    if (session.status !== "completed" || !session.completedAt) continue;
    for (const exercise of session.exercises) {
      const comparisonBasis = exercise.isBodyweight
        ? "normalized-bodyweight-unknown"
        : "recorded-external";
      const volumeBasis = exercise.isBodyweight
        ? "normalized-saved-bodyweight-per-side"
        : "normalized-recorded";
      const identity = exercise.sourceExerciseId
        ? undefined
        : `unlinked:${session.id}:${exercise.id}`;
      for (const side of exercise.executionMode === "unilateral"
        ? (["left", "right"] as const)
        : [null]) {
        const evidence: SetEvidence[] = exercise.sets
          .filter((s) => s.isComplete && s.setType !== "warmup")
          .flatMap((set) => {
            const reps =
              side === "left" ? set.leftReps : side === "right" ? set.rightReps : set.bilateralReps;
            const load =
              side === "left"
                ? set.leftWeight
                : side === "right"
                  ? set.rightWeight
                  : set.bilateralWeight;
            if (!isWorkingRep(reps) || (load != null && !validLoad(load))) return [];
            if (!exercise.isBodyweight && !validLoad(load)) return [];
            return [
              {
                sourceKind: "normalized",
                sessionId: session.id,
                exerciseOccurrenceId: exercise.id,
                setId: set.id,
                setOrder: set.order,
                exerciseId: exercise.sourceExerciseId,
                workoutDate: session.workoutDate,
                completedAt: session.completedAt,
                executionMode: exercise.executionMode,
                side,
                isBodyweight: exercise.isBodyweight,
                bodyweight: session.bodyweightKg ?? null,
                load,
                reps,
                setType: (set.setType ?? "normal") as SetEvidence["setType"],
                isExtra: set.isExtra,
                comparisonBasis,
                volumeBasis,
              },
            ];
          });
        if (!evidence.length) continue;
        evidence.sort((a, b) => a.setOrder - b.setOrder || a.setId.localeCompare(b.setId));
        const strongest = [...evidence].sort(
          (a, b) => (b.load ?? -1) - (a.load ?? -1) || b.reps - a.reps,
        )[0]!;
        const mostReps = [...evidence].sort(
          (a, b) => b.reps - a.reps || (b.load ?? -1) - (a.load ?? -1),
        )[0]!;
        const volumes = evidence.map((s) => {
          const load = exercise.isBodyweight
            ? session.bodyweightKg == null
              ? null
              : session.bodyweightKg + (s.load ?? 0)
            : s.load;
          return load == null ? null : load * s.reps;
        });
        const performance = {
          ...setPerformance(strongest),
          repLoad: mostReps.load,
          repCount: mostReps.reps,
          volume: volumes.some((v) => v == null)
            ? null
            : volumes.reduce<number>((n, v) => n + v!, 0),
          sets: evidence,
        };
        const key = `${identity ?? exercise.sourceExerciseId}:${side ?? "bilateral"}${exercise.isBodyweight ? ":bodyweight" : ""}`;
        records.push({
          key,
          identity,
          exerciseId: exercise.sourceExerciseId,
          name: exercise.name,
          side,
          isBodyweight: exercise.isBodyweight,
          comparisonBasis,
          volumeBasis,
          performances: [performance],
          bestWeight: null,
          bestReps: null,
          bestVolume: null,
        });
      }
    }
  }
  return mergePersonalRecords(records, []);
}

export function deriveLegacyPersonalRecords(data: AppData): PersonalRecord[] {
  const records: PersonalRecord[] = [];
  for (const workout of Object.values(data.workouts)) {
    if (workout.status === "draft") continue;
    for (const [entryIndex, entry] of workout.entries.entries()) {
      const bodyweight = isBodyweight(entry.exercise) || entry.bodyweight != null;
      const comparisonBasis = bodyweight
        ? "legacy-effective-bodyweight"
        : volumeMultiplier(entry.exercise) === 2
          ? "legacy-dumbbell-pair"
          : "legacy-recorded";
      const volumeBasis = comparisonBasis;
      const load = effectiveLoad(entry);
      const sets: SetEvidence[] = entry.reps.flatMap((reps, index) =>
        isWorkingRep(reps)
          ? [
              {
                sourceKind: "legacy",
                sessionId: `legacy:${workout.date}`,
                exerciseOccurrenceId: `legacy:${workout.date}:${entryIndex}`,
                setId: `legacy:${workout.date}:${entryIndex}:${index}`,
                setOrder: index + 1,
                exerciseId: null,
                workoutDate: workout.date,
                completedAt: workout.completedAt ?? null,
                executionMode: "bilateral",
                side: null,
                isBodyweight: bodyweight,
                bodyweight: entry.bodyweight ?? null,
                load,
                reps,
                setType: "normal",
                isExtra: false,
                comparisonBasis,
                volumeBasis,
              },
            ]
          : [],
      );
      if (!sets.length) continue;
      const strongest = [...sets].sort((a, b) => b.reps - a.reps)[0]!;
      records.push({
        key: `legacy:${entry.exercise}:bilateral:${comparisonBasis}`,
        exerciseId: null,
        name: entry.exercise,
        side: null,
        isBodyweight: bodyweight,
        comparisonBasis,
        volumeBasis,
        ...(personalRecordNameKey(entry.exercise)
          ? {}
          : { identity: `legacy-unidentified:${workout.date}:${entryIndex}` }),
        performances: [
          { ...setPerformance(strongest), sets, volume: exerciseMetrics(entry).volume },
        ],
        bestWeight: null,
        bestReps: null,
        bestVolume: null,
      });
    }
  }
  return mergePersonalRecords([], records);
}

/** Retain complete source occurrences supporting every comparison, not every past session. */
export function recordComparisonBaseline(record: PersonalRecord): PersonalRecord {
  const estimate = estimatedMaxPoints(record).sort((a, b) => b.value - a.value)[0];
  const support = [
    record.bestWeight,
    record.bestReps,
    record.bestVolume,
    ...(record.repsAtLoad ?? []),
    estimate?.evidence ? setPerformance(estimate.evidence) : null,
  ].filter((p): p is RecordPerformance => p != null);
  const occurrences = new Set(
    support
      .filter((p) => p.evidence)
      .map((p) => `${p.evidence!.sessionId}:${p.evidence!.exerciseOccurrenceId}`),
  );
  return {
    ...record,
    performances: record.performances.filter((p) =>
      p.evidence
        ? occurrences.has(`${p.evidence.sessionId}:${p.evidence.exerciseOccurrenceId}`)
        : support.includes(p),
    ),
  };
}
