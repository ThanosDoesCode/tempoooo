import { test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  derivePublicPersonalRecords as records,
  deriveLegacyPersonalRecords,
  mergePersonalRecords,
  personalRecordImprovements,
  personalRecordNameKey,
} from "../src/lib/personal-records.ts";
import { estimatedSetMax, liftEstimate } from "../src/lib/strength-estimates.ts";
import { progressRecordEvents } from "../src/lib/strength-progress.ts";
import { groupExerciseRecords, exerciseRecordPresentation } from "../src/lib/exercise-records.ts";
import { completedSessionVolume } from "../src/lib/bulk-training-session-domain.ts";
import { workoutHistory } from "../src/lib/workout-history.ts";
import { privateEnduranceRecords } from "../src/lib/endurance-records.ts";

const range = { start: null, end: "2026-12-10" };
function session(id, day = "2026-10-01", values = [[20, 8]], extra = {}) {
  return {
    id,
    status: "completed",
    workoutDate: day,
    startedAt: `${day}T10:00:00Z`,
    completedAt: `${day}T11:00:00Z`,
    bodyweightKg: 80,
    exercises: [
      {
        id: `${id}:exercise`,
        sourceExerciseId: "press",
        name: "Press",
        executionMode: "bilateral",
        isBodyweight: false,
        sets: values.map(([load, reps], i) => ({
          id: `${id}:set:${i}`,
          order: i + 1,
          setType: "normal",
          isComplete: true,
          isExtra: false,
          bilateralWeight: load,
          bilateralReps: reps,
          leftWeight: load,
          leftReps: reps,
          rightWeight: load,
          rightReps: reps,
        })),
        ...extra,
      },
    ],
  };
}
const legacy = (name, patch = {}) => ({
  workouts: {
    "2026-09-01": {
      date: "2026-09-01",
      entries: [{ exercise: name, weight: 20, reps: [8], ...patch }],
    },
  },
});
test("first evidence is a baseline; same load extra reps is repetition, not weight progress", () => {
  const a = records([session("a")]);
  assert.deepEqual(personalRecordImprovements([], a), []);
  const both = records([session("a"), session("b", "2026-10-02", [[20, 9]])]);
  const changes = personalRecordImprovements(a, both);
  assert.ok(changes.some((e) => e.kind === "reps"));
  assert.ok(changes.every((e) => e.kind !== "weight"));
  assert.deepEqual(personalRecordImprovements(both, both), []);
});
test("100×1 versus 90×10 evaluates every set; preserves latest, lifetime best and support", () => {
  const r = records([
    session("a", "2026-10-01", [
      [100, 1],
      [90, 10],
    ]),
    session("b", "2026-10-02", [[80, 5]]),
  ])[0];
  const e = liftEstimate(r);
  assert.equal(e.best.value, 120);
  assert.equal(e.best.evidence.setId, "a:set:1");
  assert.equal(e.current, 80 * (1 + 5 / 30));
  assert.equal(e.series.length, 2);
});
for (const [load, reps, expected] of [
  [100, 1, 100],
  [100, 2, 100 * (1 + 2 / 30)],
  [90, 10, 120],
  [100, 11, null],
  [100, 0, null],
  [0, 8, null],
  [Infinity, 8, null],
  [-1, 8, null],
  [null, 8, null],
  [100, NaN, null],
  [100, 1.5, null],
])
  test(`estimate boundary ${load}/${reps}`, () =>
    assert.equal(estimatedSetMax(load, reps), expected));
test("normal, failure, drop and extras retain provenance; warmups/incomplete/active excluded", () => {
  const s = session("a", "2026-10-01", [
    [10, 8],
    [20, 8],
    [30, 8],
    [40, 8],
    [100, 8],
    [200, 8],
  ]);
  s.exercises[0].sets.forEach((v, i) => {
    v.setType = ["normal", "failure", "drop", "normal", "warmup", "normal"][i];
    v.isExtra = i === 3;
    v.isComplete = i !== 5;
  });
  const r = records([s])[0];
  assert.equal(r.performances[0].sets.length, 4);
  assert.equal(r.bestWeight.load, 40);
  assert.equal(r.bestWeight.evidence.isExtra, true);
  assert.equal(r.performances[0].sets[1].setType, "failure");
  assert.deepEqual(records([{ ...s, status: "in_progress" }]), []);
});
test("per-load repetitions retained even when neither heaviest nor max-rep summary", () => {
  const r = records([
    session("a", "2026-10-01", [
      [30, 5],
      [20, 8],
      [10, 12],
    ]),
  ])[0];
  assert.deepEqual(
    r.repsAtLoad.map((p) => [p.load, p.reps]),
    [
      [30, 5],
      [20, 8],
      [10, 12],
    ],
  );
});
test("one session has one best improvement per load, not intermediate celebrations", () => {
  const rs = records([
    session("a"),
    session("b", "2026-10-02", [
      [20, 9],
      [20, 10],
      [20, 11],
    ]),
  ]);
  const e = progressRecordEvents(rs, range).filter((e) => e.kind === "reps");
  assert.equal(e.length, 1);
  assert.equal(e[0].performance.reps, 11);
});
test("lifetime fold precedes display filtering, including imported/backdated history", () => {
  const rs = records([
    session("b", "2026-11-02", [[20, 8]]),
    session("a", "2026-10-01", [[30, 8]]),
  ]);
  assert.equal(progressRecordEvents(rs, { start: "2026-11-01", end: "2026-12-01" }).length, 0);
  const corrected = records([
    session("b", "2026-11-02", [[40, 8]]),
    session("a", "2026-10-01", [[30, 8]]),
  ]);
  assert.ok(progressRecordEvents(corrected, range).length > 0);
  assert.equal(
    progressRecordEvents(records([session("b", "2026-11-02", [[40, 8]])]), range).length,
    0,
  );
});
test("recorded date is calendar source, separate from completion timestamp", () => {
  const s = session("a");
  s.completedAt = "2026-10-03T00:01:00Z";
  const p = records([s])[0].performances[0];
  assert.equal(p.date, "2026-10-01");
  assert.equal(p.evidence.completedAt, s.completedAt);
});
test("Legacy effective BW never merges with normalized recorded load or creates an estimate", () => {
  const s = session("a", "2026-10-01", [[10, 10]], { name: "Pull-Ups", isBodyweight: true });
  const old = deriveLegacyPersonalRecords(
    legacy("Pull-Ups", { bodyweight: 80, addedWeight: 10, loadMode: "added" }),
  );
  const merged = mergePersonalRecords(records([s]), old);
  assert.equal(merged.length, 2);
  assert.ok(merged.every((r) => liftEstimate(r).best === null));
  assert.ok(merged.every((r) => r.bestWeight === null));
  assert.equal(old[0].bestReps.load, 90);
  assert.equal(records([s])[0].bestReps.load, 10);
});
test("dumbbell volume conventions isolated without rewriting totals", () => {
  const s = session("a", "2026-10-01", [[20, 10]], { name: "Incline Dumbbell Press" });
  const old = deriveLegacyPersonalRecords(legacy("Incline Dumbbell Press", { reps: [10] }));
  assert.equal(completedSessionVolume(s), 200);
  assert.equal(old[0].bestVolume.volume, 400);
  assert.equal(mergePersonalRecords(records([s]), old).length, 2);
});
test("unilateral BW discrepancy is characterized, not silently corrected", () => {
  const s = session("a", "2026-10-01", [[0, 8]], {
    isBodyweight: true,
    executionMode: "unilateral",
  });
  assert.equal(completedSessionVolume(s), 0);
  assert.deepEqual(
    records([s]).map((r) => r.bestVolume.volume),
    [640, 640],
  );
});
test("unilateral sides independent; matching values from different sessions never imply simultaneous sides", () => {
  const a = session("a", "2026-10-01", [[20, 8]], { executionMode: "unilateral" });
  a.exercises[0].sets[0].rightWeight = 10;
  const b = session("b", "2026-10-02", [[10, 8]], { executionMode: "unilateral" });
  b.exercises[0].sets[0].rightWeight = 20;
  const model = exerciseRecordPresentation(groupExerciseRecords(records([a, b]))[0], range, "best");
  assert.equal(model.summary, null);
  assert.equal(records([a, b]).find((r) => r.side === "left").bestWeight.evidence.sessionId, "a");
});
test("exact repeated exercise occurrence/set identity used for History badges", () => {
  const a = session("a");
  const b = session("b", "2026-10-02", [[20, 8]]);
  b.exercises.push({
    ...b.exercises[0],
    id: "b:other",
    sets: [{ ...b.exercises[0].sets[0], id: "b:other:set", bilateralWeight: 30 }],
  });
  const row = workoutHistory([a, b], null)[0];
  assert.ok(row.recordSets.includes("b:other:set"));
  assert.ok(!row.recordSets.includes("b:set:0"));
});
test("same-name custom IDs, rename and deleted/recreated identities stay safe", () => {
  const a = session("a");
  const b = session("b");
  b.exercises[0].sourceExerciseId = "other";
  assert.equal(records([a, b]).length, 2);
  b.exercises[0].sourceExerciseId = "press";
  b.exercises[0].name = "Renamed";
  assert.equal(records([a, b]).length, 1);
  a.exercises[0].sourceExerciseId = null;
  assert.equal(groupExerciseRecords(records([a, b])).length, 2);
});
test("non-Latin name identities do not collapse into empty keys", () => {
  assert.notEqual(personalRecordNameKey("Πίεση"), personalRecordNameKey("Κάθισμα"));
  assert.equal(
    deriveLegacyPersonalRecords({
      workouts: {
        a: {
          date: "2026-10-01",
          entries: [
            { exercise: "Πίεση", weight: 20, reps: [8] },
            { exercise: "Κάθισμα", weight: 20, reps: [8] },
          ],
        },
      },
    }).length,
    2,
  );
});
const activity = (id, type, day, km, sec = null) => ({
  id,
  user_id: "me",
  activity_type: type,
  activity_date: day,
  distance_km: km,
  duration_seconds: sec,
  created_at: `${day}T12:00:00Z`,
  equivalent_km: 999,
});
test("raw Run/Ride records include untimed distance, exclude invalid timing and other users", () => {
  const rows = [
    activity("r", "run", "2026-10-01", 5, 1500),
    activity("r2", "run", "2026-10-02", 10),
    activity("c", "cycle", "2026-10-01", 30, 3600),
    activity("bad", "cycle", "2026-10-01", 40, Infinity),
    { ...activity("other", "run", "2026-10-01", 100, 1), user_id: "other" },
  ];
  const r = privateEnduranceRecords([...rows, rows[0]], "me", {
    start: "2026-10-01",
    end: "2026-12-10",
  });
  assert.equal(r.run.totalKm, 15);
  assert.equal(r.run.longest.id, "r2");
  assert.equal(r.run.fastest.metric, 300);
  assert.equal(r.ride.totalKm, 70);
  assert.equal(r.ride.fastest.metric, 30);
  assert.equal(r.ride.fastest.distanceKm, 30);
});
test("partial first/current calendar weeks and months cannot become completed-period records", () => {
  const rows = [
    activity("partial", "run", "2026-10-01", 100),
    activity("full", "run", "2026-10-05", 5),
    activity("current", "run", "2026-12-09", 200),
  ];
  const r = privateEnduranceRecords(rows, "me", { start: "2026-10-01", end: "2026-12-10" });
  assert.equal(r.run.bestWeek.date, "2026-10-05");
  assert.equal(r.run.bestWeek.distanceKm, 5);
  assert.equal(r.run.bestMonth.date, "2026-10-01");
  assert.equal(r.run.bestMonth.distanceKm, 105);
  assert.deepEqual(
    privateEnduranceRecords(rows, "me", { start: "2026-10-02", end: "2026-12-10" }).run.bestMonth,
    { date: "2026-11-01", distanceKm: 0 }, // only the fully observed, empty November qualifies
  );
});
test("empty/untimed records are unknown, not invented speed or split achievements", () => {
  const r = privateEnduranceRecords([activity("r", "run", "2026-10-01", 5)], "me", {
    start: "2026-10-01",
    end: "2026-10-02",
  });
  assert.equal(r.run.fastest, null);
  assert.equal(r.ride.longest, null);
  assert.equal(r.run.bestWeek, null);
});
test("large private history measurement preserves every set and session", (t) => {
  const input = Array.from({ length: 1000 }, (_, i) =>
    session(
      `s${i}`,
      `2026-${String(1 + (Math.floor(i / 28) % 10)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`,
      [
        [20, 8],
        [25, 8],
        [30, 8],
      ],
    ),
  );
  const start = performance.now();
  const r = records(input);
  const derived = performance.now();
  const events = progressRecordEvents(r, range);
  const end = performance.now();
  assert.equal(r[0].performances.length, 1000);
  assert.equal(r[0].performances.flatMap((p) => p.sets).length, 3000);
  assert.equal(events.length, 0);
  t.diagnostic(
    `1000 sessions / 3000 sets: derivation ${(derived - start).toFixed(1)}ms; record fold ${(end - derived).toFixed(1)}ms`,
  );
});

test("partial or failed canonical history cannot produce records while successful empty history stays empty", async () => {
  const { presentationComponent } = await import("./presentation-component-fixture.mjs");
  const personal = await import("../src/lib/personal-records.ts");
  const history = await import("../src/lib/workout-history.ts");
  const goals = await import("../src/lib/goal-metrics.ts");
  const core = await import("../src/lib/progress-model-core.ts");
  const periods = await import("../src/lib/progress-period.ts");
  const calc = await import("../src/lib/calc.ts");
  let result = { status: "pending", fetchStatus: "fetching", data: undefined, isLoading: true };
  const hook = presentationComponent("src/lib/progress-model.ts", {
    react: { useMemo: (fn) => fn() },
    "date-fns": await import("date-fns"),
    "./bulk-access.ts": { bulkPlanModeFor: () => "public", useMemberships: () => ({ data: [] }) },
    "./bulk-progress-query.ts": {},
    "./bulk-training-sessions.ts": { useCompletedBulkTrainingSessions: () => result },
    "./calc.ts": calc,
    "./goal-metrics.ts": goals,
    "./workout-history.ts": history,
    "./personal-records.ts": personal,
    "./progress-model-core.ts": core,
    "./progress-period.ts": periods,
    "./store.ts": {
      useBulkMeta: () => ({ bulkId: "profile" }),
      useAppData: () => ({ workouts: {} }),
    },
  });
  assert.equal(hook.useStrengthModel().records.length, 0);
  assert.equal(hook.useStrengthModel().loading, true);
  result = {
    status: "error",
    fetchStatus: "idle",
    data: undefined,
    isLoading: false,
    error: new Error("older page failed"),
  };
  assert.equal(hook.useStrengthModel().records.length, 0);
  assert.equal(hook.useStrengthModel().error.message, "older page failed");
  result = { status: "success", fetchStatus: "idle", data: [], isLoading: false };
  assert.equal(hook.useStrengthModel().records.length, 0);
  assert.equal(hook.useStrengthModel().loading, false);
});

test("Legacy repeated same-name occurrences annotate only the correct source-relative entry", async () => {
  const { legacyRecordSetKey } = await import("../src/lib/workout-history.ts");
  const data = {
    workouts: {
      a: { date: "2026-10-01", entries: [{ exercise: "Press", weight: 10, reps: [8] }] },
      b: {
        date: "2026-10-02",
        entries: [
          { exercise: "Press", weight: 10, reps: [8] },
          { exercise: "Press", weight: 20, reps: [8] },
        ],
      },
    },
  };
  const row = workoutHistory([], data)[0];
  assert.ok(row.recordSets.includes(legacyRecordSetKey(row.date, "Press", 0, 1)));
  assert.ok(!row.recordSets.includes(legacyRecordSetKey(row.date, "Press", 0, 0)));
});

test("same-day normalized sessions compare by source identity, not date inequality", async () => {
  const { strengthProgress } = await import("../src/lib/strength-progress.ts");
  const a = session("a", "2026-10-01", [[20, 8]]);
  const b = session("b", "2026-10-01", [[25, 8]]);
  b.completedAt = "2026-10-01T12:00Z";
  const progress = strengthProgress(records([a, b])[0], range);
  assert.equal(progress.sessions, 2);
  assert.equal(progress.changeKg, 5);
  const repeated = session("c", "2026-10-01", [[20, 8]]);
  repeated.exercises.push({
    ...repeated.exercises[0],
    id: "c:another",
    sets: [{ ...repeated.exercises[0].sets[0], id: "c:another:set", bilateralWeight: 25 }],
  });
  assert.equal(strengthProgress(records([repeated])[0], range).baseline, null);
});

for (const [first, second] of [
  ["A-B", "AB"],
  ["Πίεση-στήθους", "Πίεσηστήθους"],
  ["क़", "क"],
  ["άσκηση", "ασκηση"],
  ["", " "],
]) {
  for (const [weight, reps] of [
    [30, 10],
    [20, 10],
  ])
    test(`name-only identity cannot manufacture any improvement: ${JSON.stringify(first)} versus ${JSON.stringify(second)} at ${weight}/${reps}`, () => {
      const data = {
        workouts: {
          a: { date: "2026-10-01", entries: [{ exercise: first, weight: 20, reps: [8] }] },
        },
      };
      const before = deriveLegacyPersonalRecords(data);
      const after = deriveLegacyPersonalRecords({
        workouts: {
          ...data.workouts,
          b: { date: "2026-10-02", entries: [{ exercise: second, weight, reps: [reps] }] },
        },
      });
      assert.equal(after.length, 2);
      assert.deepEqual(personalRecordImprovements(before, after), []);
      assert.deepEqual(progressRecordEvents(after, range), []);
    });
}
test("NFC-equivalent Greek/non-Latin names retain exact identity without dropping marks", () => {
  for (const name of ["Πίεση", "क़", "Café"]) {
    assert.equal(personalRecordNameKey(name), personalRecordNameKey(name.normalize("NFD")));
    const r = deriveLegacyPersonalRecords({
      workouts: {
        a: { date: "2026-10-01", entries: [{ exercise: name, weight: 20, reps: [8] }] },
        b: {
          date: "2026-10-02",
          entries: [{ exercise: name.normalize("NFD"), weight: 25, reps: [8] }],
        },
      },
    });
    assert.equal(r.length, 1);
    assert.ok(progressRecordEvents(r, range).some((e) => e.kind === "weight"));
  }
  assert.notEqual(personalRecordNameKey("A-B"), personalRecordNameKey("AB"));
  assert.notEqual(personalRecordNameKey("क़"), personalRecordNameKey("क"));
});
test("source-session count separates same-day workouts, dedupes occurrences/sides and retains Legacy sources", async () => {
  const { exerciseRecordSessionCount } = await import("../src/lib/exercise-records.ts");
  const a = session("a", "2026-10-01", [[20, 8]], { executionMode: "unilateral" });
  a.exercises.push({
    ...a.exercises[0],
    id: "a:repeat",
    sets: [{ ...a.exercises[0].sets[0], id: "a:repeat:set" }],
  });
  const b = session("b", "2026-10-01", [[25, 8]], { executionMode: "unilateral" });
  const grouped = groupExerciseRecords(records([a, b]));
  assert.equal(exerciseRecordSessionCount(grouped[0]), 2);
  const old = deriveLegacyPersonalRecords({
    workouts: {
      a: {
        date: "2026-10-01",
        entries: [
          { exercise: "Press", weight: 15, reps: [8] },
          { exercise: "Press", weight: 15, reps: [8] },
        ],
      },
    },
  });
  const mixed = groupExerciseRecords(mergePersonalRecords(records([a, b]), old));
  assert.equal(mixed.length, 1);
  assert.equal(exerciseRecordSessionCount(mixed[0]), 3);
});
