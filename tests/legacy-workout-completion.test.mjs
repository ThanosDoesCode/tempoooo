import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import * as types from "../src/lib/types.ts";
import * as training from "../src/lib/training.ts";
import * as calc from "../src/lib/calc.ts";
import * as goals from "../src/lib/goal-metrics.ts";
import * as history from "../src/lib/workout-history.ts";
import * as network from "../src/lib/network-errors.ts";
import * as browserData from "../src/lib/browser-data.ts";
import * as workoutCompletion from "../src/lib/workout-completion-sync.ts";
import { accountUI, deferred } from "./account-ui-fixture.mjs";
import { presentationComponent } from "./presentation-component-fixture.mjs";

const date = "2026-12-10";
const workout = {
  date,
  type: "Chest & Back",
  status: "completed",
  completedAt: "2026-12-10T12:15:00Z",
  entries: [{ exercise: "Cable Row", weight: 20, reps: [10] }],
};
const data = { ...types.DEFAULT_DATA, workouts: { [date]: workout } };

function legacyEditor(
  t,
  {
    onSave,
    onRefreshSaved,
    cacheKey = "training-draft:user:profile:2026-12-10",
    restored = workout,
    sharedStorage,
  },
) {
  const values = sharedStorage ?? new Map(restored ? [[cacheKey, JSON.stringify(restored)]] : []);
  const localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const draft = presentationComponent(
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
      "@/lib/calc": calc,
      "@/lib/types": types,
      "@/lib/training": training,
      "@/lib/workout-draft": draft,
      "@/lib/browser-data": browserData,
      "@/lib/network-errors": network,
      "@/lib/workout-completion-sync": workoutCompletion,
    },
    { date, data, cacheKey, onSave, onRefreshSaved },
    {
      document: { addEventListener() {}, removeEventListener() {} },
      HTMLElement: class {},
      setInterval() {},
      clearInterval() {},
    },
  );
  t.after(() => ui.dispose());
  return {
    ui,
    values,
    cacheKey,
    submit: () =>
      ui.find("form")[0].props.onSubmit({
        preventDefault() {},
        currentTarget: { reportValidity: () => true },
      }),
  };
}

test("Legacy acknowledgement from a previous editor preserves changed replacement input", async (t) => {
  const held = deferred();
  const storage = new Map();
  const original = legacyEditor(t, {
    sharedStorage: storage,
    onSave: async (_value, acknowledge) => {
      await held.promise;
      acknowledge();
    },
  });
  original.submit();
  original.ui.dispose();
  const next = legacyEditor(t, {
    sharedStorage: storage,
    onSave: () => new Promise(() => {}),
  });
  next.ui
    .find("DecimalInput")
    .find((node) => node.props.value === 20)
    .props.onChange(42);
  const draft = storage.get(next.cacheKey);
  assert.match(draft, /"weight":42/);
  held.resolve();
  await new Promise(setImmediate);
  assert.equal(storage.get(next.cacheKey), draft);
});

test("Legacy history autosave leaves inputs available during a deferred refresh", async (t) => {
  const pending = deferred();
  let requests = 0;
  const writes = [];
  const f = historyEditor(
    t,
    {
      invalidateQueries: () => {
        requests++;
        return pending.promise;
      },
      getQueryCache: () => ({ findAll: () => [], subscribe: () => () => {} }),
    },
    async (value, userId, acknowledge) => {
      assert.equal(userId, "user");
      writes.push(value);
      acknowledge();
      return true;
    },
  );
  f.ui
    .find("DecimalInput")
    .find((node) => node.props.value === 20)
    .props.onChange(42);
  await f.ui.flush();
  assert.equal(writes.length, 1, f.ui.text());
  assert.equal(requests, 1, f.ui.text());
  const disabled = f.ui.find("fieldset")[0].props.disabled;
  f.ui
    .find("DecimalInput")
    .find((node) => node.props.value === 42)
    .props.onChange(44);
  await f.ui.flush();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].entries[0].weight, 44);
  assert.equal(requests, 2);
  pending.resolve();
  await f.ui.flush();
  assert.equal(disabled, false, "background history refresh must not disable further edits");
});

function historyEditor(t, overrides, saveWorkout) {
  const client = new QueryClient();
  client.invalidateQueries = overrides.invalidateQueries;
  const route = accountUI("src/routes/_authenticated/bulk/training_.history.tsx", "Route", {
    "@tanstack/react-query": { useQueryClient: () => client },
    "@tanstack/react-router": {
      createFileRoute: () => (options) => ({
        options,
        useSearch: () => ({ legacy: date }),
      }),
    },
    "@/components/WorkoutHistory": { WorkoutDetail: "WorkoutDetail" },
    "@/components/TrainingSession": { TrainingSession: "TrainingSession" },
    "@/lib/bulk-training-sessions": {
      useCompletedBulkTrainingSessions: () => ({
        status: "success",
        fetchStatus: "idle",
        data: [],
      }),
      useActiveBulkTrainingSession: () => ({ data: null }),
      workoutHistoryInvalidationKeys: () => [["bulk-training-sessions"]],
    },
    "@/lib/workout-history": history,
    "@/lib/calc": calc,
    "@/lib/network-errors": network,
    "@/lib/workout-completion-sync": workoutCompletion,
    "@/lib/store": {
      useAppData: () => data,
      useBulkMeta: () => ({ bulkId: "profile" }),
      useActions: () => ({ saveWorkout }),
    },
    "@/lib/training-plans-query": { useActiveTrainingPlan: () => ({ data: null }) },
    "@/lib/bulk-access": { useMemberships: () => ({ data: [] }), bulkPlanModeFor: () => "legacy" },
    "@/lib/goal-metrics": goals,
    "@/lib/auth": { useAuth: () => ({ user: { id: "user" } }) },
  });
  t.after(() => route.dispose());
  return legacyEditor(t, route.find("WorkoutDetail")[0].props.legacyEditor.props);
}

test("Legacy History treats acknowledged persistence as saved when its refresh fails", async (t) => {
  const calls = [];
  let refreshes = 0;
  const f = historyEditor(
    t,
    {
      invalidateQueries: async () => {
        if (++refreshes === 1) throw new Error("refresh failed");
      },
      getQueryCache: () => ({ findAll: () => [], subscribe: () => () => {} }),
    },
    async (...args) => {
      calls.push(args);
    },
  );
  f.submit();
  await f.ui.flush();
  assert.equal(calls.length, 1);
  assert.match(f.ui.text(), /Saved entries/, f.ui.text());
  assert.match(f.ui.text(), /Workout saved\. Some workout information couldn’t refresh/);
  assert.doesNotMatch(f.ui.text(), /Unsynced|Retry completion/);
  assert.equal(f.values.has(f.cacheKey), false);
  f.ui.button("Refresh history").props.onClick();
  await f.ui.flush();
  assert.equal(refreshes, 2);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(f.ui.text(), /couldn’t refresh/);
});

test("Legacy completion is saved before projection settles and duplicate submissions never persist again", async (t) => {
  const projection = deferred();
  const calls = [];
  const f = legacyEditor(t, {
    onSave: async (value, acknowledge) => {
      calls.push(value);
      acknowledge();
      return projection.promise;
    },
  });
  f.submit();
  f.submit();
  assert.match(f.ui.text(), /Saved entries.*Workout saved\. Refreshing history/);
  assert.equal(f.values.has(f.cacheKey), false);
  projection.resolve(false);
  await f.ui.flush();
  assert.match(f.ui.text(), /Workout saved\. Reload this page/);
  f.submit();
  assert.equal(calls.length, 1);
});

for (const status of [400, 503]) {
  test(`Legacy completion response ${status} retains the draft and permits a deliberate retry`, async (t) => {
    const calls = [];
    const f = legacyEditor(t, {
      onSave: async (value, acknowledge) => {
        calls.push(value);
        if (calls.length === 1) throw Object.assign(new Error("Workout rejected"), { status });
        acknowledge();
        return true;
      },
    });
    f.submit();
    await f.ui.flush();
    assert.match(
      f.ui.text(),
      status === 503 ? /Couldn’t confirm the workout was saved/ : /Workout rejected/,
    );
    assert.match(f.ui.text(), /Retry completion/);
    assert.doesNotMatch(f.ui.text(), /Workout saved\.|Saved entries/);
    assert.equal(f.values.has(f.cacheKey), true);
    assert.equal(calls.length, 1);
    f.submit();
    await f.ui.flush();
    assert.equal(calls.length, 2);
    assert.equal(calls[0], calls[1]);
    assert.match(f.ui.text(), /Saved entries/);
    assert.equal(f.values.has(f.cacheKey), false);
  });
}
