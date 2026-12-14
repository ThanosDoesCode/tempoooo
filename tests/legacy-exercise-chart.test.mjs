import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { QueryClient } from "@tanstack/react-query";
import * as types from "../src/lib/types.ts";
import * as training from "../src/lib/training.ts";
import * as calc from "../src/lib/calc.ts";
import * as goals from "../src/lib/goal-metrics.ts";
import * as workoutHistory from "../src/lib/workout-history.ts";
import {
  captureAccountDraftGuard,
  clearAccountScopedBrowserData,
} from "../src/lib/browser-data.ts";
import { authenticatedUserChanged } from "../src/lib/query-cancellation.ts";
import { accountUI, deferred } from "./account-ui-fixture.mjs";
import { presentationComponent } from "./presentation-component-fixture.mjs";

const day = "2026-10-04";
const exercise = "Cable Row";
const workout = (date, weight, reps = [10, 8, 6], status = "completed") => ({
  date,
  type: "Chest & Back",
  status,
  entries: [{ exercise, weight, reps }],
});
const past = [workout("2026-10-02", 45), workout("2026-10-03", 47.5, [9, 8, 6])];
const draft = workout(day, 50, [8, 7, 6], "draft");
const data = (saved = past) => ({
  ...types.DEFAULT_DATA,
  workouts: Object.fromEntries([...saved, draft].map((entry) => [entry.date, entry])),
});
const recharts = Object.fromEntries(
  ["ResponsiveContainer", "LineChart", "Line", "XAxis", "YAxis", "Tooltip", "CartesianGrid"].map(
    (part) => [part, part],
  ),
);
const step = () => setImmediate();

function chartImport() {
  const request = deferred();
  let requests = 0;
  let evaluations = 0;
  return {
    load() {
      requests++;
      return request.promise;
    },
    success() {
      evaluations++;
      request.resolve(
        presentationComponent("src/components/LegacyExerciseChart.tsx", { recharts }),
      );
    },
    fail() {
      request.reject(new Error("Fixture chunk could not load"));
    },
    get requests() {
      return requests;
    },
    get evaluations() {
      return evaluations;
    },
  };
}

function editor(
  t,
  { module = chartImport(), saved = past, storage = new Map(), user = "a", onSave } = {},
) {
  const cacheKey = `training-draft:${user}:profile:${day}`;
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  const draftModule = presentationComponent(
    "src/lib/workout-draft.ts",
    { "./types.ts": types },
    { localStorage },
  );
  const ui = accountUI(
    "src/components/TrainingSession.tsx",
    "TrainingSession",
    {
      "./ui-kit": { Card: "Card", Note: "Note", SectionTitle: "SectionTitle" },
      "./DecimalInput": { DecimalInput: "DecimalInput" },
      "./ExerciseNotes": { ExerciseNotes: "ExerciseNotes" },
      "./LegacyExerciseChart": {
        // The VM compiles import() to a deferred require. A thenable lets the test hold it open.
        then(resolve, reject) {
          return module.load().then(resolve, reject);
        },
      },
      recharts,
      "@/lib/calc": calc,
      "@/lib/types": types,
      "@/lib/training": training,
      "@/lib/workout-draft": draftModule,
      "@/lib/browser-data": { captureAccountDraftGuard },
    },
    {
      date: day,
      data: data(saved),
      cacheKey,
      onSave: onSave ?? (async (_value, acknowledge) => acknowledge()),
    },
    {
      document: { addEventListener() {}, removeEventListener() {} },
      HTMLElement: class {},
      setInterval() {
        return 1;
      },
      clearInterval() {},
    },
  );
  t.after(() => ui.dispose());
  return {
    ui,
    storage,
    cacheKey,
    module,
    open() {
      ui.button("View progress").props.onClick();
    },
    close() {
      ui.button("Hide progress").props.onClick();
    },
    number(value) {
      return ui.find("DecimalInput").find((node) => node.props.value === value);
    },
  };
}

test("the ordinary Legacy editor and sparse progress never load the chart module", async (t) => {
  for (const [saved, copy] of [
    [[], /No saved sessions/],
    [[past[0]], /1 session logged/],
  ]) {
    const view = editor(t, { saved });
    assert.ok(view.number(50));
    assert.equal(view.module.requests, 0);
    view.open();
    assert.match(view.ui.text(), copy);
    await step();
    assert.equal(view.module.requests, 0);
    assert.equal(view.ui.find("LineChart").length, 0);
    assert.equal(view.ui.button("Hide progress").props["aria-expanded"], true);
  }
});

test("opening meaningful progress shows loading and reopening reuses resolved chart code", async (t) => {
  const saved = [...past, workout("2026-10-05", 99)];
  const view = editor(t, { saved });
  assert.equal(view.module.requests, 0);
  assert.equal(view.ui.find("LineChart").length, 0);
  view.open();
  const status = view.ui.find("p").find((node) => node.props.role === "status");
  assert.match(status.props.children, /Loading progress chart/);
  assert.match(view.ui.text(), /Past sessions/);
  assert.doesNotMatch(view.ui.text(), /5 Oct 2026/);
  await step();
  assert.equal(view.module.requests, 1);
  view.module.success();
  await step();

  assert.equal(view.ui.find("LineChart").length, 1);
  view.close();
  assert.equal(view.ui.find("LineChart").length, 0);
  view.open();
  assert.equal(view.ui.find("LineChart").length, 1);
  assert.equal(view.module.requests, 1);
});

test("the authored chart renders the same complete dated series and labels", async (t) => {
  const saved = [...past, workout("2026-10-05", 99)];
  const view = editor(t, { saved });
  view.open();
  assert.match(view.ui.text(), /Past sessions/);
  assert.doesNotMatch(view.ui.text(), /5 Oct 2026/);
  if (!view.ui.find("LineChart").length) {
    await step();
    view.module.success();
    await step();
  }
  const [chart] = view.ui.find("LineChart");
  const actual = chart.props.data;
  const expected = calc.exerciseHistory(data(saved), exercise).filter((row) => row.date <= day);
  assert.deepEqual(actual, expected);
  const series = view.ui.find("Line").map(({ props }) => [props.dataKey, props.name, props.type]);
  assert.deepEqual(series, [
    ["weight", "Load kg (effective for bodyweight)", "monotone"],
    ["bestReps", "Best reps", "monotone"],
  ]);
  assert.equal(view.ui.find("XAxis")[0].props.tickFormatter(actual[0].date), "2 Oct");
  t.diagnostic(
    JSON.stringify({
      kind: "chart",
      series,
      points: actual.map(({ date, weight, bestReps, volume }) => ({
        date,
        weight,
        bestReps,
        volume,
      })),
    }),
  );
});

test("pending and failed chart work keep the editor, rest control and unsynced draft usable", async (t) => {
  const storage = new Map();
  const save = deferred();
  t.after(() => save.resolve());
  const view = editor(t, { storage, onSave: () => save.promise });
  view.ui.button("Start 2:00").props.onClick();
  view.open();
  assert.match(view.ui.text(), /Loading progress chart/);
  assert.ok(view.ui.button("Stop"));
  assert.equal(view.ui.find("fieldset")[0].props.disabled, false);
  view.number(50).props.onChange(55);
  assert.ok(view.number(55));
  await step();
  const saved = storage.get(view.cacheKey);
  assert.match(saved, /"weight":55/);
  view.module.fail();
  await step();
  assert.match(view.ui.text(), /Chart couldn’t load. Past sessions are still available below/);
  assert.match(view.ui.text(), /Past sessions/);
  assert.ok(view.ui.button("Stop"));
  assert.ok(view.number(55));
  assert.equal(storage.get(view.cacheKey), saved);
  view.close();
  view.open();
  assert.match(view.ui.text(), /Chart couldn’t load/);
  assert.equal(view.module.requests, 1, "failed module is not retried automatically");

  view.ui.dispose();
  const returned = editor(t, { storage });
  assert.ok(returned.number(55));
  assert.match(returned.ui.text(), /Unsynced edits restored/);
  assert.equal(returned.module.requests, 0);
});

test("closing before import resolution keeps progress closed and can reuse the loaded code when reopened", async (t) => {
  const view = editor(t);
  view.open();
  view.ui.render();
  await step();
  assert.equal(view.module.requests, 1);
  view.close();
  view.ui.render();
  view.module.success();
  await step();
  assert.equal(view.ui.find("LineChart").length, 0);
  assert.ok(view.number(50));
  view.open();
  view.ui.render();
  await step();
  assert.equal(view.ui.find("LineChart").length, 1);
  assert.equal(view.module.requests, 2, "one import call per pending mounted demand");
  assert.equal(
    view.module.evaluations,
    1,
    "the instrumented loader reuses the already resolved module",
  );
});

for (const visits of [["b"], ["b", "a"]]) {
  test(`late chart code never restores old exercise history after a→${visits.join("→")}`, async (t) => {
    const a = editor(t);
    a.open();
    a.ui.render();
    await step();
    assert.equal(a.module.requests, 1);
    let user = "a";
    for (const next of visits) {
      if (authenticatedUserChanged(user, next)) clearAccountScopedBrowserData(null, null);
      user = next;
    }

    // Leave the stale component mounted here, so the existing visit guard is tested independently
    // of the route's account/date-keyed remount.
    a.module.success();
    await step();
    assert.equal(a.ui.find("LineChart").length, 0);
    assert.doesNotMatch(a.ui.text(), /Past sessions/);
    const current = editor(t, {
      user: visits.at(-1),
      module: a.module,
      saved: [workout("2026-09-01", 11), workout("2026-09-02", 12)],
    });
    current.open();
    current.ui.render();
    await step();
    const [chart] = current.ui.find("LineChart");
    assert.deepEqual(
      chart.props.data.map(({ weight }) => weight),
      [11, 12],
    );
    assert.equal(a.module.evaluations, 1);
  });
}

test("unmounting during import leaves another consumer's chart and its history independent", async (t) => {
  const module = chartImport();
  const first = editor(t, { module });
  const second = editor(t, {
    module,
    saved: [workout("2026-09-01", 30), workout("2026-09-02", 35)],
  });
  for (const view of [first, second]) {
    view.open();
    view.ui.render();
  }
  await step();
  assert.equal(module.requests, 2);
  first.ui.dispose();
  module.success();
  await step();
  const [chart] = second.ui.find("LineChart");
  assert.deepEqual(
    chart.props.data.map(({ weight }) => weight),
    [30, 35],
  );
  assert.equal(module.evaluations, 1);
});

test("authored Public Training and normalized History never mount the Legacy editor", (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  let legacyMounts = 0;
  let search = {};
  const completed = {
    id: "completed-workout",
    workoutDate: day,
    status: "completed",
    workoutDayName: "Upper A",
    planName: "Fixture plan",
    startedAt: day + "T11:00:00Z",
    completedAt: day + "T12:00:00Z",
    exercises: [
      {
        id: "fixture-row",
        name: exercise,
        executionMode: "bilateral",
        isBodyweight: false,
        sets: [
          {
            id: "fixture-set",
            order: 1,
            setType: "normal",
            isComplete: true,
            bilateralWeight: 35,
            bilateralReps: 10,
          },
        ],
      },
    ],
  };
  const shared = {
    "@tanstack/react-query": { useQueryClient: () => client },
    "@/components/TrainingSession": {
      TrainingSession() {
        legacyMounts++;
        return null;
      },
    },
    "@/lib/auth": { useAuth: () => ({ user: { id: "a" } }) },
    "@/lib/store": {
      useAppData: () => data(),
      useBulkMeta: () => ({ bulkId: "profile", role: "owner" }),
      useActions: () => ({}),
    },
    "@/lib/bulk-access": { useMemberships: () => ({ data: [] }), bulkPlanModeFor: () => "public" },
    "@/lib/training-plans-query": {
      useActiveTrainingPlan: () => ({ data: { id: "plan", days: [], updatedAt: "test" } }),
    },
    "@/lib/bulk-training-sessions": {
      useCompletedBulkTrainingSessions: () => ({ data: [completed], status: "success" }),
      useActiveBulkTrainingSession: () => ({ data: null }),
      useCompletedSessionDates: () => ({ data: [] }),
    },
    "@/lib/calc": calc,
    "@/lib/goal-metrics": goals,
    "@/lib/workout-history": workoutHistory,
    "@/lib/network-errors": {},
  };
  const training = accountUI("src/routes/_authenticated/bulk/training.tsx", "Route", {
    ...shared,
    "@/components/NavRows": { NavRows: "NavRows" },
    "@/components/TempoDateTimePicker": { TempoDatePicker: "TempoDatePicker" },
    "@/components/PageSkeleton": { PageSkeleton: "PageSkeleton" },
    "@/components/ui/button": { Button: "Button" },
    "@/components/TrainingPlanSetup": { TrainingPlanOverview: "TrainingPlanOverview" },
    "@/lib/bulk-progression-query": { useBulkProgressionTargets: () => ({ data: {} }) },
  });
  const history = accountUI("src/routes/_authenticated/bulk/training_.history.tsx", "Route", {
    ...shared,
    "@tanstack/react-router": {
      createFileRoute: () => (options) => ({ options, useSearch: () => search }),
    },
    "@/components/WorkoutHistory": {
      WorkoutHistoryList: "WorkoutHistoryList",
      WorkoutDetail: "WorkoutDetail",
      WorkoutTimeDialog: "WorkoutTimeDialog",
      ConfirmWorkoutRemoval: "ConfirmWorkoutRemoval",
    },
  });
  t.after(() => {
    training.dispose();
    history.dispose();
  });
  assert.equal(training.find("TrainingPlanOverview").length, 1);
  assert.equal(history.find("WorkoutHistoryList").length, 1);
  search = { session: completed.id };
  const [detail] = history.find("WorkoutDetail");
  assert.equal(detail.props.row.session, completed);
  assert.equal(detail.props.legacyEditor, null);
  assert.equal(legacyMounts, 0);
});
