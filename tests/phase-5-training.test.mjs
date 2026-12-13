import * as browserData from "../src/lib/browser-data.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import * as workoutCompletion from "../src/lib/workout-completion-sync.ts";
import * as navigation from "../src/lib/in-app-back.ts";
import {
  QueryClient,
  QueryObserver,
  isCancelledError,
  onlineManager,
  focusManager,
} from "@tanstack/react-query";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";
import * as domain from "../src/lib/bulk-training-session-domain.ts";
import * as plans from "../src/lib/training-plans.ts";
import { TRAINING_SETUP_OPTIONS } from "../src/lib/bulk-onboarding.ts";
import * as progression from "../src/lib/bulk-progression.ts";
import * as guidance from "../src/lib/bulk-next-session-guidance.ts";
import * as overviewPresentation from "../src/lib/workout-overview-presentation.ts";
import { EXERCISE_MUSCLE_CATEGORIES, MUSCLE_GROUPS } from "../src/lib/exercise-library.ts";
import { isFocusScreen, LOG_ACTIONS } from "../src/lib/main-navigation.ts";
import { deferred } from "./account-ui-fixture.mjs";
import { sourceObservers, tick as sourceTick } from "./source-sync-fixture.mjs";
import * as sourceSync from "../src/lib/source-sync.ts";
import * as sourceKeys from "../src/lib/source-query-keys.ts";
const read = (p) => readFile(new URL(`../${p}`, import.meta.url), "utf8");
const require = createRequire(import.meta.url);
const jsx = (type, props) => ({ type, props });
const nodes = (tree, predicate) =>
  !tree || typeof tree !== "object"
    ? []
    : Array.isArray(tree)
      ? tree.flatMap((child) => nodes(child, predicate))
      : [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
const text = (tree) =>
  tree == null || typeof tree === "boolean"
    ? ""
    : Array.isArray(tree)
      ? tree.map(text).join(" ")
      : typeof tree === "object"
        ? text(tree.props?.children)
        : String(tree);
const find = (tree, label) =>
  nodes(
    tree,
    (n) =>
      text(n).trim().replace(/\s+/g, " ") === label && (n.type === "button" || n.type === "Button"),
  )[0];
const workoutSource = await read("src/components/BulkWorkoutSession.tsx");
const planSource = await read("src/components/TrainingPlanSetup.tsx");
const makeSet = (id, order, overrides = {}) => ({
  id,
  order,
  isExtra: false,
  isComplete: false,
  setType: "normal",
  rpe: null,
  bilateralWeight: null,
  bilateralReps: null,
  leftWeight: null,
  leftReps: null,
  rightWeight: null,
  rightReps: null,
  ...overrides,
});
const exercise = (id = "ex1", overrides = {}) => ({
  id,
  sourceExerciseId: "system:press",
  sourcePlanExerciseId: id,
  name: id === "ex1" ? "Real press" : "Real row",
  order: id === "ex1" ? 1 : 2,
  executionMode: "bilateral",
  isBodyweight: false,
  targetSets: 2,
  targetRepMin: 8,
  targetRepMax: 12,
  notes: "Bench notch 3",
  sets: [makeSet(`${id}-s1`, 1), makeSet(`${id}-s2`, 2)],
  ...overrides,
});
const session = (overrides = {}) => ({
  id: "session1",
  bulkProfileId: "owner1",
  planId: "plan1",
  planName: "Actual program",
  planDayId: "day1",
  workoutDayName: "Actual workout",
  workoutDayOrder: 1,
  status: "in_progress",
  startedAt: "2026-10-03T10:00:00Z",
  completedAt: null,
  updatedAt: "2026-10-03T10:00:00Z",
  workoutDate: "2026-10-03",
  bodyweightKg: 70,
  exercises: [exercise(), exercise("ex2")],
  ...overrides,
});
// Execute authored component handlers, preserving hook slots and refs across renders.
// UI wrappers are inert; no replica of mutation, draft or recommendation logic is used.
function fixture(source, exportName, initialProps, options = {}) {
  let props = initialProps,
    index = 0,
    fail = false,
    blocker = null,
    timerId = 0;
  const slots = [],
    calls = [],
    invalidations = [],
    destinations = [],
    effects = [],
    timers = new Map(),
    intervals = new Map(),
    storage = options.sharedStorage ?? new Map(options.storage ?? []);
  const record = async (name, ...args) => {
    calls.push([name, ...args]);
    if (blocker) await blocker;
    if (name === "finishBulkTrainingSession" && options.finishError) throw options.finishError;
    if (fail) throw Error("Network request failed");
    options.onMutation?.(name, ...args);
  };
  const queryClient = new QueryClient();
  queryClient.invalidateQueries = async (filter) => invalidations.push(filter.queryKey);
  const modules = {
    "@/lib/browser-data": browserData,
    "@/lib/workout-completion-sync": workoutCompletion,
    "@/lib/source-sync": sourceSync,
    "@/lib/source-query-keys": sourceKeys,
    react: {
      useState(initial) {
        const i = index++;
        slots[i] ??= { value: typeof initial === "function" ? initial() : initial };
        return [
          slots[i].value,
          (next) => {
            slots[i].value = typeof next === "function" ? next(slots[i].value) : next;
          },
        ];
      },
      useRef(initial) {
        return (slots[index++] ??= { current: initial });
      },
      useMemo(fn) {
        index++;
        return fn();
      },
      useCallback(fn) {
        index++;
        return fn;
      },
      useSyncExternalStore(subscribe, getSnapshot) {
        const i = index++;
        if (!slots[i]) {
          slots[i] = { notifications: 0 };
          effects.push(() => {
            slots[i].cleanup = subscribe(() => slots[i].notifications++);
          });
        }
        return getSnapshot();
      },
      useEffect(fn, deps) {
        const i = index++;
        const prev = slots[i];
        if (!prev || deps?.some((d, j) => d !== prev.deps?.[j])) {
          effects.push(() => {
            prev?.cleanup?.();
            slots[i].cleanup = fn();
          });
          slots[i] = { deps };
        }
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "react-dom": { createPortal: (children) => children },
    "@tanstack/react-router": {
      useRouter: () => undefined,
      Link: "Link",
      useNavigate: () => async (d) => destinations.push(d),
      createFileRoute: () => (config) => config,
    },
    "@tanstack/react-query": {
      useQueryClient: () => queryClient,
    },
    sonner: {
      toast: { success: (m) => calls.push(["success", m]), error: (m) => calls.push(["error", m]) },
    },
    "@/lib/utils": { cn: (...c) => c.filter(Boolean).join(" ") },
    "@/lib/network-errors": { userFacingError: () => "Save failed. Input preserved." },
    "@/lib/bulk-training-session-domain": domain,
    "@/lib/bulk-progression": progression,
    "@/lib/bulk-next-session-guidance": guidance,
    "@/lib/workout-overview-presentation": overviewPresentation,
    "@/lib/bulk-training-sessions": Object.fromEntries(
      [
        "saveBulkTrainingSet",
        "addBulkTrainingSet",
        "removeBulkTrainingSet",
        "finishBulkTrainingSession",
        "discardBulkTrainingSession",
      ].map((name) => [name, (...args) => record(name, ...args)]),
    ),
    "@/lib/training-plans": plans,
    "@/lib/bulk-onboarding": { TRAINING_SETUP_OPTIONS },
    "@/lib/training-plans-query": {
      useTrainingPlanTemplates: () => ({
        data: options.templates ?? [],
        isLoading: false,
        error: null,
      }),
      ...Object.fromEntries(
        [
          "instantiateTrainingPlan",
          "switchTrainingPlan",
          "switchToEmptyTrainingPlan",
          "createEmptyTrainingPlan",
        ].map((name) => [name, (...a) => record(name, ...a)]),
      ),
    },
  };
  const schedule = (fn) => {
    timers.set(++timerId, fn);
    return timerId;
  };
  const browser = {
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    setInterval: (fn, delay) => {
      intervals.set(++timerId, { fn, delay });
      return timerId;
    },
    clearInterval: (id) => intervals.delete(id),
    ...options.browser,
  };
  const context = {
    crypto: globalThis.crypto,
    exports: {},
    Date: options.now
      ? class extends Date {
          static now() {
            return options.now();
          }
        }
      : Date,
    window: browser,
    document: { addEventListener() {}, removeEventListener() {} },
    setTimeout: schedule,
    clearTimeout: (id) => timers.delete(id),
    console,
    require(name) {
      if (name === "@/lib/in-app-back") return navigation;
      if (name.endsWith("HistoryBackLink")) return { HistoryBackLink: "HistoryBackLink" };
      if (name.endsWith("UnsavedSettingsDialog"))
        return { UnsavedSettingsDialog: "UnsavedSettingsDialog" };
      if (options.modules?.[name]) return options.modules[name];
      if (modules[name]) return modules[name];
      if (name === "date-fns") return require(name);
      if (
        name.includes("ui") ||
        name === "lucide-react" ||
        name.includes("DecimalInput") ||
        name.endsWith("BackControl") ||
        name.endsWith("TempoDateTimePicker")
      )
        return new Proxy({}, { get: (_, key) => String(key) });
      throw Error(name);
    },
  };
  vm.runInNewContext(
    ts.transpileModule(
      source +
        (source === workoutSource ? "\nexport { WorkoutSetRow, WorkoutControlsPortal };" : ""),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      },
    ).outputText,
    context,
  );
  return {
    render() {
      index = 0;
      return exportName === "Route"
        ? context.exports.Route.component(props)
        : context.exports[exportName](props);
    },
    update(next) {
      props = next;
    },
    calls,
    invalidations,
    destinations,
    storage,
    intervals,
    timers,
    get notifications() {
      return slots.reduce((total, slot) => total + (slot?.notifications ?? 0), 0);
    },
    tick() {
      intervals.forEach(({ fn }) => fn());
    },
    setFail(v) {
      fail = v;
    },
    setBlocker(p) {
      blocker = p;
    },
    runEffects() {
      effects.splice(0).forEach((fn) => fn());
    },
    unmount() {
      slots.forEach((slot) => slot?.cleanup?.());
    },
    async flushTimers() {
      const pending = [...timers.values()];
      timers.clear();
      await Promise.all(pending.map((fn) => fn()));
      await new Promise(setImmediate);
    },
    type(name) {
      return context.exports[name];
    },
  };
}
const setRows = (tree) =>
  nodes(tree, (n) => typeof n.type === "function" && n.type.name === "WorkoutSetRow");
const finishAnyway = (f) => {
  find(f.render(), "Finish").props.onClick();
  return nodes(f.render(), (n) => n.type === "AlertDialogAction" && text(n) === "Finish anyway")[0]
    .props.onClick;
};
const finishCalls = (f) => f.calls.filter(([name]) => name === "finishBulkTrainingSession");
const workoutDraftKey = "tempo:bulk-workout-draft:owner1:session1";

test("acknowledged Finish reconciles fresh linked Planner and authoritative Streak observers", async (t) => {
  const { client, planner, streak, state, calls, watch } = sourceObservers(t);
  const linked = await watch(planner.plannedItemQueryOptions("owner1", "planned-workout"));
  const inactive = planner.plannerUpcomingQueryOptions("owner1", "2026-10-03");
  await watch(inactive, false);
  const other = await watch(planner.plannedItemQueryOptions("other-profile", "planned-workout"));
  const rings = await watch(streak.streakQueryOptions("owner"));
  assert.equal(linked().sessionStatus, "in_progress");
  assert.equal(rings().thisWeek.rings.find((r) => r.key === "train").state, "open");
  const start = calls.length;
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: session(), progression: {} },
    {
      modules: { "@tanstack/react-query": { useQueryClient: () => client } },
      onMutation(name) {
        if (name === "finishBulkTrainingSession") {
          state.workoutStatus = "completed";
          state.trainClosed = true;
        }
      },
    },
  );
  finishAnyway(f)();
  await sourceTick();
  assert.equal(finishCalls(f).length, 1);
  assert.match(text(f.render()), /Workout saved/);
  assert.deepEqual(
    {
      status: linked().sessionStatus,
      staleUpcoming: client.getQueryState(inactive.queryKey).isInvalidated,
      ring: rings().thisWeek.rings.find((r) => r.key === "train").state,
      reads: calls
        .slice(start)
        .map(([kind, owner]) => [kind, owner])
        .sort(),
    },
    {
      status: "completed",
      staleUpcoming: true,
      ring: "closed",
      reads: [
        ["planned_activities", "owner1"],
        ["recompute_streak", "owner"],
      ],
    },
  );
  assert.equal(other().sessionStatus, "in_progress");
});

for (const offline of [false, true]) {
  test(`acknowledged Finish remains saved when Planner refresh is ${offline ? "offline" : "rejected"} and a read retry never finishes again`, async (t) => {
    const { client, planner, state, calls, watch } = sourceObservers(t);
    const linked = await watch(planner.plannedItemQueryOptions("owner1", "planned-workout"));
    const online = onlineManager.isOnline();
    t.after(() => onlineManager.setOnline(online));
    const before = calls.length;
    const f = fixture(
      workoutSource,
      "BulkWorkoutSessionView",
      { session: session(), progression: {} },
      {
        modules: { "@tanstack/react-query": { useQueryClient: () => client } },
        onMutation(name) {
          if (name !== "finishBulkTrainingSession") return;
          state.workoutStatus = "completed";
          if (offline) onlineManager.setOnline(false);
          else state.plannerError = true;
        },
      },
    );
    finishAnyway(f)();
    await sourceTick();
    assert.match(text(f.render()), /Workout saved\. Some workout information couldn’t refresh/);
    assert.equal(linked().sessionStatus, "in_progress");
    assert.equal(calls.length - before, offline ? 0 : 1);
    state.plannerError = false;
    onlineManager.setOnline(true);
    find(f.render(), "Refresh workout information").props.onClick();
    await sourceTick();
    assert.equal(linked().sessionStatus, "completed");
    assert.equal(finishCalls(f).length, 1);
    assert.equal(calls.length - before, offline ? 1 : 2);
  });
}

test("reopening during Finish cannot dispatch newer input that the old acknowledgement would erase", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const storage = new Map();
  const held = deferred();
  const props = { session: session(), progression: {} };
  const options = {
    sharedStorage: storage,
    modules: { "@tanstack/react-query": { useQueryClient: () => client } },
  };
  const original = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  original.setBlocker(held.promise);
  finishAnyway(original)();
  await new Promise(setImmediate);
  assert.equal(finishCalls(original).length, 1);
  original.unmount();
  const reopened = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  const reopenedText = text(reopened.render());
  reopened.runEffects();
  setRows(reopened.render())[0]?.props.onChange({ bilateralWeight: 42, bilateralReps: 10 });
  const draftBefore = storage.get(workoutDraftKey);
  held.resolve();
  await new Promise(setImmediate);
  const reopenedAfter = text(reopened.render());
  assert.ok(reopened.notifications > 0, "the mounted replacement received cache notifications");
  reopened.setFail(true);
  await reopened.flushTimers();
  const observation = {
    pending: reopenedText.includes("Finishing"),
    draftBefore: draftBefore?.includes("42") ?? false,
    saved: reopenedAfter.includes("Workout saved"),
    dispatchedAfterFinish: reopened.calls.filter(([name]) => name === "saveBulkTrainingSet").length,
    draftAfter: storage.has(workoutDraftKey),
  };
  assert.deepEqual(observation, {
    pending: true,
    draftBefore: false,
    saved: true,
    dispatchedAfterFinish: 0,
    draftAfter: false,
  });
});

test("the shared Finish boundary precedes set flush and prevents an already-open confirmation from dispatching twice", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const props = { session: session(), progression: {} };
  const options = {
    sharedStorage: new Map(),
    modules: { "@tanstack/react-query": { useQueryClient: () => client } },
  };
  const first = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  const second = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  const secondConfirm = finishAnyway(second);
  second.runEffects();
  setRows(first.render())[0].props.onChange({ bilateralWeight: 42, bilateralReps: 10 });
  const firstConfirm = finishAnyway(first);
  first.runEffects();
  const held = deferred();
  first.setBlocker(held.promise);
  firstConfirm();
  secondConfirm();
  await new Promise(setImmediate);
  assert.equal(first.calls.filter(([name]) => name === "saveBulkTrainingSet").length, 1);
  assert.equal(finishCalls(first).length, 0);
  assert.equal(second.calls.length, 0);
  assert.match(text(second.render()), /Finishing/);
  assert.equal(workoutCompletion.readWorkoutCompletion(client, "session1").phase, "pending");
  first.unmount();
  held.resolve();
  await new Promise(setImmediate);
  assert.equal(finishCalls(first).length, 1);
  assert.equal(second.calls.length, 0);
  assert.match(text(second.render()), /Workout saved/);
  assert.equal(options.sharedStorage.has(workoutDraftKey), false);
  second.unmount();
});

test("acknowledgement leaves conflicting draft values and fences queued autosave, add, remove and discard callbacks", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const props = { session: session(), progression: {} };
  const storage = new Map();
  const options = {
    sharedStorage: storage,
    modules: { "@tanstack/react-query": { useQueryClient: () => client } },
  };
  const original = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  const complete = finishAnyway(original);
  original.runEffects();
  const other = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  const edit = setRows(other.render())[0].props;
  const add = find(other.render(), "Add set").props.onClick;
  const discard = discardConfirmation(other).props.onClick;
  edit.onChange({ bilateralWeight: 42, bilateralReps: 10 });
  const queued = [...other.timers.values()][0];
  const conflicting = storage.get(workoutDraftKey);
  assert.match(conflicting, /"bilateralWeight":42/);
  const held = deferred();
  original.setBlocker(held.promise);
  complete();
  await new Promise(setImmediate);
  assert.equal(finishCalls(original).length, 1);
  held.resolve();
  await new Promise(setImmediate);
  other.render();
  other.runEffects();
  queued();
  edit.onRetry();
  edit.onChange({ rpe: 9 });
  edit.onRemove();
  add();
  discard({ preventDefault() {} });
  await other.flushTimers();
  assert.equal(other.calls.length, 0);
  assert.equal(storage.get(workoutDraftKey), conflicting);
  const saved = session({ status: "completed", completedAt: "2026-10-03T11:00:00Z" });
  other.update({ ...props, session: saved });
  assert.match(text(other.render()), /Review unsaved set edits kept on this device/);
  assert.match(text(other.render()), /42/);
  other.runEffects();
  assert.equal(storage.get(workoutDraftKey), conflicting);
  assert.ok(nodes(other.render(), (n) => n.type?.name === "CompletedWorkout").length);
});

test("a replacement editor can continue and finish after the old editor's confirmed rejection", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const props = { session: session(), progression: {} };
  const options = { modules: { "@tanstack/react-query": { useQueryClient: () => client } } };
  const original = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  const pending = deferred();
  original.setBlocker(pending.promise);
  const finish = finishAnyway(original);
  original.runEffects();
  finish();
  await new Promise(setImmediate);
  original.unmount();
  const reopened = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  assert.match(text(reopened.render()), /Finishing/);
  reopened.runEffects();
  pending.reject(Object.assign(new Error("confirmed rejection"), { status: 400 }));
  await new Promise(setImmediate);
  assert.match(text(reopened.render()), /You can continue logging or try again/);
  assert.equal(workoutCompletion.readWorkoutCompletion(client, "session1").phase, "rejected");
  setRows(reopened.render())[0].props.onChange({ bilateralWeight: 42, bilateralReps: 10 });
  assert.ok(reopened.storage.has(workoutDraftKey));
  finishAnyway(reopened)();
  await new Promise(setImmediate);
  assert.equal(finishCalls(original).length, 1);
  assert.equal(
    original.calls.some(([kind]) => kind === "error"),
    false,
  );
  assert.equal(finishCalls(reopened).length, 1);
  assert.equal(reopened.calls.filter(([kind]) => kind === "saveBulkTrainingSet").length, 1);
  assert.equal(reopened.storage.has(workoutDraftKey), false);
  assert.match(text(reopened.render()), /Workout saved/);
  reopened.unmount();
});

test("a replacement recovers the original unsaved set if the pre-Finish flush fails", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const props = { session: session(), progression: {} };
  const options = {
    sharedStorage: new Map(),
    modules: { "@tanstack/react-query": { useQueryClient: () => client } },
  };
  const original = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  setRows(original.render())[0].props.onChange({ bilateralWeight: 42, bilateralReps: 10 });
  const finish = finishAnyway(original);
  original.runEffects();
  const held = deferred();
  original.setBlocker(held.promise);
  finish();
  await new Promise(setImmediate);
  assert.equal(finishCalls(original).length, 0);
  original.unmount();

  const replacement = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  assert.match(text(replacement.render()), /Finishing/);
  replacement.runEffects();
  held.reject(new Error("set write failed"));
  await new Promise(setImmediate);
  replacement.render();
  replacement.runEffects();
  assert.equal(finishCalls(original).length, 0);
  assert.equal(setRows(replacement.render())[0].props.draft.bilateralWeight, 42);
  await replacement.flushTimers();
  assert.equal(replacement.calls.filter(([name]) => name === "saveBulkTrainingSet").length, 1);
  assert.equal(options.sharedStorage.has(workoutDraftKey), false);
  replacement.unmount();
});

test("completion entries survive idle garbage collection, skip refetch, and clear with the account scope", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 5 } } });
  t.after(() => client.clear());
  const observed = [];
  const stop = workoutCompletion.observeWorkoutCompletion(client, "session1", () => {
    observed.push(workoutCompletion.readWorkoutCompletion(client, "session1")?.phase);
  });
  const first = workoutCompletion.publishWorkoutCompletion(client, "session1", {
    phase: "pending",
  });
  client.setQueryData(["ordinary-idle"], true);
  t.mock.timers.tick(100);
  assert.equal(client.getQueryData(["ordinary-idle"]), undefined);
  assert.equal(workoutCompletion.readWorkoutCompletion(client, "session1"), first);
  assert.equal(workoutCompletion.readWorkoutCompletion(client, "different-workout"), undefined);
  workoutCompletion.publishWorkoutCompletion(client, "session1", {
    phase: "saved",
    refresh: "ready",
  });
  await client.refetchQueries(
    { queryKey: workoutCompletion.workoutCompletionKey("session1"), type: "all" },
    { throwOnError: true },
  );
  t.mock.timers.tick(100);
  assert.equal(workoutCompletion.readWorkoutCompletion(client, "session1").phase, "saved");
  resetUserScopedQueries(client);
  assert.equal(workoutCompletion.readWorkoutCompletion(client, "session1"), undefined);
  assert.equal(observed.at(-1), undefined);
  assert.ok(observed.includes("pending"));
  assert.ok(observed.includes("saved"));
  stop();
});

test("active workout keeps one header Finish and a pinned rest/navigation dock without duplicate finish controls", () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  const assertActions = (tree) => {
    assert.equal(nodes(tree, (n) => n.type === "Button" && text(n) === "Finish").length, 1);
    assert.ok(find(nodes(tree, (n) => n.type === "header")[0], "Finish"));
    assert.ok(find(tree, "Minimise"));
    assert.ok(find(tree, "Previous"));
    assert.ok(find(tree, "Next exercise"));
    const dock = nodes(tree, (n) => n.props["aria-label"] === "Workout controls")[0];
    assert.match(dock.props.className, /fixed.*bottom-0/);
    assert.match(
      dock.props.className,
      /my-0!/,
      "page spacing must not lift the dock off the bottom",
    );
    assert.ok(find(dock, "Previous"));
    assert.ok(find(dock, "Next exercise"));
    const navigation = nodes(dock, (n) => n.props.className?.includes("grid-cols-2"))[0];
    assert.match(navigation.props.className, /mt-4.*gap-4/);
    for (const label of ["Previous", "Next exercise"])
      assert.match(find(navigation, label).props.className, /min-h-12.*min-w-0/);
    assert.match(dock.props.className, /16px\+env\(safe-area-inset-bottom\)/);
    assert.equal(find(dock, "Finish workout"), undefined);
    assert.doesNotMatch(text(dock), /Done with set|Discard workout/);
    assert.match(tree.props.className, /184px\+env\(safe-area-inset-bottom\)/);
    assert.match(text(tree), /0\s*\/\s*4\s+sets/);
    assert.match(text(tree), /0 kg volume/);
    assert.ok(nodes(tree, (n) => n.props.style?.width === "0%").length);
  };
  assertActions(f.render());
  assert.equal(find(f.render(), "Previous").props.disabled, true);
  find(f.render(), "Next exercise").props.onClick();
  assertActions(f.render());
  assert.equal(find(f.render(), "Next exercise").props.disabled, true);
  assert.equal(
    nodes(f.render(), (n) => n.type === "section" && !n.props.hidden)[0].props["aria-label"],
    "Real row",
  );
  find(f.render(), "Previous").props.onClick();
  assert.equal(find(f.render(), "Next exercise").props.disabled, false);
  find(f.render(), "Finish").props.onClick();
  assert.ok(nodes(f.render(), (n) => n.type === "AlertDialog" && n.props.open).length);
  assert.match(text(f.render()), /Finish with incomplete sets\?/);
  assert.equal(f.calls.length, 0); // Finish still requires confirmation for incomplete sets.
});

test("set checkmark still saves once and starts rest while elapsed, +15s and Skip use the existing deadline", async () => {
  let now = Date.parse("2026-10-03T10:02:03Z");
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: session(), progression: {} },
    { now: () => now },
  );
  f.render();
  f.runEffects();
  assert.equal([...f.intervals.values()][0].delay, 1000);
  assert.match(text(nodes(f.render(), (n) => n.type === "header")[0]), /2:03/);
  setRows(f.render())[0].props.onChange({ bilateralWeight: 20, bilateralReps: 10, rpe: 8.5 });
  const row = fixture(workoutSource, "WorkoutSetRow", setRows(f.render())[0].props);
  const check = nodes(
    row.render(),
    (n) => n.type === "button" && n.props["aria-label"] === "Save Real press set 1",
  )[0];
  assert.equal(check.props.disabled, true); // The existing autosave must settle first.
  await f.flushTimers();
  row.update(setRows(f.render())[0].props);
  const savedCheck = nodes(
    row.render(),
    (n) => n.type === "button" && n.props["aria-label"] === "Save Real press set 1",
  )[0];
  assert.equal(savedCheck.props.disabled, false);
  savedCheck.props.onClick();
  savedCheck.props.onClick();
  await new Promise(setImmediate);
  const rest = () => nodes(f.render(), (n) => n.props.role === "timer")[0];
  assert.match(text(rest()), /2:00/);
  assert.equal(f.calls.filter(([name]) => name === "saveBulkTrainingSet").length, 1);
  assert.equal(f.calls.find(([name]) => name === "saveBulkTrainingSet")[2].rpe, 8.5);
  assert.match(text(f.render()), /1\s*\/\s*4\s+sets/);
  assert.match(text(f.render()), /200 kg volume/);
  now += 30_000;
  f.tick();
  assert.match(text(rest()), /1:30/);
  assert.match(text(nodes(f.render(), (n) => n.type === "header")[0]), /2:33/);
  find(f.render(), "+15s").props.onClick();
  assert.match(text(rest()), /1:45/);
  find(f.render(), "+15s").props.onClick();
  assert.match(text(rest()), /2:00/);
  now += 121_000;
  f.tick();
  assert.equal(rest(), undefined);
  find(f.render(), "Start 2:00 rest").props.onClick();
  assert.match(text(rest()), /2:00/);
  find(f.render(), "Skip").props.onClick();
  assert.equal(rest(), undefined);
  assert.ok(find(f.render(), "Start 2:00 rest"));
});

test("Discard workout is inside Finish confirmation and still requires its separate destructive confirmation", async () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  setRows(f.render())[0].props.onChange({ bilateralWeight: 20 });
  find(f.render(), "Finish").props.onClick();
  const finishDialog = nodes(f.render(), (n) => n.type === "AlertDialog" && n.props.open)[0];
  const trigger = find(finishDialog, "Discard workout");
  assert.match(trigger.props.className, /text-danger/);
  trigger.props.onClick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.storage.has("tempo:bulk-workout-draft:owner1:session1"), true);
  assert.ok(nodes(f.render(), (n) => n.type === "AlertDialog" && n.props.open).length);
  assert.match(text(f.render()), /Discard this workout\?/);
  const confirm = nodes(
    f.render(),
    (n) => n.type === "AlertDialogAction" && text(n) === "Discard workout",
  )[0];
  confirm.props.onClick({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(([name]) => name === "discardBulkTrainingSession").length, 1);
  assert.equal(f.calls.filter(([name]) => name === "finishBulkTrainingSession").length, 0);
  assert.equal(f.storage.has("tempo:bulk-workout-draft:owner1:session1"), false);
  assert.equal(f.destinations[0].href, "/bulk/training");
  assert.equal(f.destinations[0].replace, true);
});

const discardConfirmation = (f) => {
  find(f.render(), "Finish").props.onClick();
  const finish = nodes(f.render(), (n) => n.type === "AlertDialog" && n.props.open)[0];
  find(finish, "Discard workout").props.onClick();
  return nodes(
    f.render(),
    (n) => n.type === "AlertDialogAction" && text(n).trim() === "Discard workout",
  )[0];
};

test("discard waits for pending saves, blocks repeated confirmation, and does not autosave after deletion", async () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  let resolve;
  f.setBlocker(new Promise((done) => (resolve = done)));
  setRows(f.render())[0].props.onChange({ bilateralWeight: 20, bilateralReps: 10 });
  await f.flushTimers();
  assert.equal(f.calls.filter(([name]) => name === "saveBulkTrainingSet").length, 1);
  // A queued change must not begin another save once discard has been confirmed.
  setRows(f.render())[0].props.onChange({ rpe: 8 });
  const confirm = discardConfirmation(f);
  let prevented = 0;
  confirm.props.onClick({ preventDefault: () => prevented++ });
  confirm.props.onClick({ preventDefault: () => prevented++ });
  await new Promise(setImmediate);
  assert.equal(prevented, 2, "Radix must not auto-close/pop while deletion is pending");
  const dialog = nodes(f.render(), (n) => n.type === "AlertDialog" && n.props.open)[0];
  assert.equal(dialog.props.dismissible, false);
  assert.equal(f.calls.filter(([name]) => name === "discardBulkTrainingSession").length, 0);
  assert.equal(f.storage.size, 1);
  resolve();
  await new Promise(setImmediate);
  await f.flushTimers();
  confirm.props.onClick({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(([name]) => name === "discardBulkTrainingSession").length, 1);
  assert.equal(f.calls.filter(([name]) => name === "saveBulkTrainingSet").length, 1);
  assert.equal(f.storage.size, 0);
  assert.equal(f.destinations.length, 1);
});

test("failed discard retains the workout/draft, does not navigate, and resumes autosave", async () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  setRows(f.render())[0].props.onChange({ bilateralWeight: 20, bilateralReps: 10, rpe: 8 });
  f.setFail(true);
  discardConfirmation(f).props.onClick({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(f.storage.size, 1);
  assert.equal(f.destinations.length, 0);
  assert.equal(f.invalidations.length, 0);
  assert.equal(setRows(f.render())[0].props.draft.rpe, 8);
  assert.equal(find(f.render(), "Finish").props.disabled, false);
  f.setFail(false);
  await f.flushTimers();
  assert.equal(f.calls.filter(([name]) => name === "saveBulkTrainingSet").length, 1);
  assert.equal(f.storage.size, 0);
});

test("successful discard suppresses unavailable rendering before clearing detail/resume caches; late reads cannot restore them", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const value = session();
  const key = ["bulk-training-session", value.id];
  const active = ["bulk-training-session", "active", value.bulkProfileId];
  client.setQueryData(key, value);
  client.setQueryData(active, value);
  client.setQueryData(["bulk-training-session", "active", "another-owner"], { id: "keep" });
  let resolve;
  let signal;
  const queryFn = (context) => {
    signal = context.signal;
    return new Promise((done) => (resolve = done));
  };
  const observer = new QueryObserver(client, { queryKey: key, queryFn, staleTime: Infinity });
  let discarded = false;
  const unavailable = [];
  const stop = observer.subscribe((result) => {
    if (result.data === null && !discarded) unavailable.push(true);
  });
  const read = client.fetchQuery({ queryKey: key, queryFn, staleTime: 0 });
  // TanStack may resolve cancellation to its prior cached snapshot. Neither that
  // reverted result nor the late transport response may restore the deleted cache.
  const cancelled = read.then(
    (reverted) => assert.equal(reverted.id, value.id),
    (error) => assert.ok(isCancelledError(error)),
  );
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    {
      session: value,
      progression: {},
      onDiscarded() {
        discarded = true;
      },
    },
    { modules: { "@tanstack/react-query": { useQueryClient: () => client } } },
  );
  try {
    discardConfirmation(f).props.onClick({ preventDefault() {} });
    await new Promise(setImmediate);
    assert.equal(discarded, true);
    assert.deepEqual(unavailable, []);
    assert.equal(signal.aborted, true);
    assert.equal(client.getQueryData(key), null);
    assert.equal(client.getQueryData(active), null);
    assert.equal(
      client.getQueryData(["bulk-training-session", "active", "another-owner"]).id,
      "keep",
    );
    resolve(value);
    await cancelled;
    await new Promise(setImmediate);
    assert.equal(client.getQueryData(key), null);
    assert.equal(f.destinations.length, 1);
  } finally {
    stop();
    client.clear();
  }
});

test("a stale discard acknowledgement cannot republish cache or navigate after the account changes", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  t.after(() => client.clear());
  const value = session();
  const detail = ["bulk-training-session", value.id];
  const active = ["bulk-training-session", "active", value.bulkProfileId];
  client.setQueryData(detail, value);
  client.setQueryData(active, value);
  let release;
  let announced = false;
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    {
      session: value,
      progression: {},
      onDiscarded: () => {
        announced = true;
      },
    },
    { modules: { "@tanstack/react-query": { useQueryClient: () => client } } },
  );
  f.setBlocker(new Promise((resolve) => (release = resolve)));
  discardConfirmation(f).props.onClick({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(([name]) => name === "discardBulkTrainingSession").length, 1);
  browserData.clearAccountScopedBrowserData(null, null);
  resetUserScopedQueries(client);
  // The account can even return and populate the same active-query key before the acknowledgement.
  browserData.clearAccountScopedBrowserData(null, null);
  resetUserScopedQueries(client);
  const fresh = { ...value, updatedAt: "fresh snapshot" };
  client.setQueryData(active, fresh);
  release();
  await new Promise(setImmediate);
  assert.equal(client.getQueryData(detail), undefined);
  assert.equal(client.getQueryData(active), fresh);
  assert.equal(f.destinations.length, 0);
  assert.equal(announced, false);
});

test("navigation/refresh failures after committed discard are never reported as failed deletion", async () => {
  for (const failNavigation of [true, false]) {
    const client = new QueryClient();
    client.invalidateQueries = async () => {
      if (!failNavigation) throw new Error("refresh failed");
    };
    const f = fixture(
      workoutSource,
      "BulkWorkoutSessionView",
      { session: session(), progression: {} },
      {
        modules: {
          "@tanstack/react-router": {
            useRouter: () => undefined,
            useNavigate: () => async () => {
              if (failNavigation) throw new Error("navigation failed");
            },
            Link: "Link",
          },
          "@tanstack/react-query": {
            useQueryClient: () => client,
          },
        },
      },
    );
    discardConfirmation(f).props.onClick({ preventDefault() {} });
    await new Promise(setImmediate);
    assert.ok(f.calls.some(([kind]) => kind === "success"));
    assert.deepEqual(
      f.calls.filter(([kind]) => kind === "error").map(([, message]) => message),
      [
        failNavigation
          ? "Workout discarded. Use Back to leave this screen."
          : "Workout discarded. Could not refresh your training data.",
      ],
    );
    assert.equal(f.storage.size, 0);
    assert.equal(find(f.render(), "Finish").props.disabled, true);
  }
});

for (const width of [320, 375, 390, 430])
  for (const count of [1, 3, 5, 8, 12])
    test(`${width}px workout with ${count} exercises keeps one accessible, ordered indicator strip`, () => {
      const exercises = Array.from({ length: count }, (_, i) => exercise(`exercise-${i + 1}`));
      const f = fixture(workoutSource, "BulkWorkoutSessionView", {
        session: session({ exercises }),
        progression: {},
      });
      const strip = nodes(
        f.render(),
        (n) => n.props.ref && n.props.className?.includes("overflow-x-auto"),
      )[0];
      assert.ok(strip);
      assert.match(strip.props.className, /flex-nowrap/);
      assert.doesNotMatch(strip.props.className, /flex-wrap(?:\s|$)/);
      const buttons = nodes(strip, (n) => n.type === "button");
      assert.equal(buttons.length, count);
      buttons.forEach((button, i) => {
        assert.match(button.props.className, /min-h-11 min-w-11/);
        assert.equal(button.props["aria-label"], `Exercise ${i + 1}: ${exercises[i].name}`);
        button.props.onClick();
        const visible = nodes(f.render(), (n) => n.type === "section" && !n.props.hidden);
        assert.equal(visible[0].props["aria-label"], exercises[i].name);
      });
      const viewport = width - 40;
      const innerWidth = Math.max(viewport, count * 44 + (count - 1) * 4);
      assert.ok(innerWidth >= viewport);
      assert.match(strip.props.className, /min-w-0.*overflow-x-auto/);
    });

for (const width of [320, 375, 390, 430])
  test(`${width}px indicator strip reveals the selected exercise without scrolling the page`, () => {
    const f = fixture(workoutSource, "BulkWorkoutSessionView", {
      session: session({ exercises: Array.from({ length: 12 }, (_, i) => exercise(`ex${i}`)) }),
      progression: {},
    });
    const strip = nodes(f.render(), (n) => n.props.className?.includes("overflow-x-auto"))[0];
    const viewport = {
      children: Array.from({ length: 12 }, (_, i) => ({
        offsetLeft: 20 + i * 48,
        offsetWidth: 44,
      })),
      offsetLeft: 20,
      scrollLeft: 0,
      clientWidth: width - 40,
    };
    strip.props.ref.current = viewport;
    f.runEffects();
    const buttons = nodes(strip, (n) => n.type === "button");
    buttons[11].props.onClick();
    f.render();
    f.runEffects();
    assert.equal(viewport.scrollLeft, 11 * 48 + 44 - viewport.clientWidth);
    buttons[0].props.onClick();
    f.render();
    f.runEffects();
    assert.equal(viewport.scrollLeft, 0);
  });

test("compact Finish confirmation keeps balanced 48px actions and cancellation leaves the workout untouched", () => {
  const value = session({
    exercises: [
      exercise("ex1", {
        sets: [makeSet("set", 1, { bilateralWeight: 20, bilateralReps: 10, rpe: 8 })],
      }),
    ],
  });
  const f = fixture(workoutSource, "BulkWorkoutSessionView", { session: value, progression: {} });
  const before = setRows(f.render())[0].props.draft;
  find(f.render(), "Finish").props.onClick();
  const dialog = nodes(f.render(), (n) => n.type === "AlertDialog" && n.props.open)[0];
  assert.ok(dialog);
  assert.match(text(dialog), /Finish this workout\?/);
  assert.match(text(dialog), /Your logged sets will be saved to workout history\./);
  const content = nodes(dialog, (n) => n.type === "AlertDialogContent")[0];
  assert.match(content.props.className, /gap-3.*p-4/);
  const row = nodes(dialog, (n) => n.type === "AlertDialogFooter")[0];
  assert.match(row.props.className, /grid grid-cols-2 gap-2/);
  for (const kind of ["AlertDialogCancel", "AlertDialogAction"]) {
    assert.match(nodes(row, (n) => n.type === kind)[0].props.className, /h-12 w-full/);
  }
  assert.equal(text(nodes(row, (n) => n.type === "AlertDialogCancel")[0]), "Keep logging");
  assert.equal(text(nodes(row, (n) => n.type === "AlertDialogAction")[0]), "Finish workout");
  const actions = nodes(dialog, (n) => n.type === "div" && n.props.className === "space-y-1")[0];
  assert.ok(find(actions, "Discard workout"));
  assert.match(find(actions, "Discard workout").props.className, /min-h-11.*text-xs.*text-danger/);
  // Radix AlertDialogCancel closes through the existing Root callback; it has no mutation handler.
  assert.equal(nodes(row, (n) => n.type === "AlertDialogCancel")[0].props.onClick, undefined);
  dialog.props.onOpenChange(false);
  assert.equal(nodes(f.render(), (n) => n.type === "AlertDialog" && n.props.open).length, 0);
  assert.deepEqual(setRows(f.render())[0].props.draft, before);
  assert.equal(f.calls.length, 0);
});

test("Phase 5 focus shows real exercises, keeps hidden sets mounted, and preserves per-set RPE drafts", async () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  let tree = f.render();
  assert.match(text(tree), /Actual workout/);
  assert.equal(setRows(tree).length, 4);
  assert.equal(nodes(tree, (n) => n.type === "section" && n.props.hidden).length, 1);
  assert.match(text(tree), /Bench notch 3/);
  setRows(tree)[0].props.onChange({
    bilateralWeight: 22.5,
    bilateralReps: 10,
    rpe: 8.5,
    setType: "drop",
  });
  find(f.render(), "Next exercise").props.onClick();
  tree = f.render();
  assert.equal(setRows(tree)[0].props.draft.rpe, 8.5);
  await f.flushTimers();
  const saved = f.calls.find(([name]) => name === "saveBulkTrainingSet");
  assert.equal(saved[1], "session1");
  assert.equal(saved[2].rpe, 8.5);
  assert.equal(saved[2].setType, "drop");
  assert.equal(saved[2].bilateralWeight, 22.5);
});

test("Phase 5 resumes server and unsynced RPE without another session or cross-account drafts", async () => {
  const value = session({
    exercises: [
      exercise("ex1", {
        sets: [makeSet("saved", 1, { rpe: 9.5, bilateralWeight: 20, bilateralReps: 10 })],
      }),
    ],
  });
  const key = "tempo:bulk-workout-draft:owner1:session1";
  const recovered = {
    saved: {
      id: "saved",
      rpe: 8,
      setType: "failure",
      bilateralWeight: 22.5,
      bilateralReps: 10,
      leftWeight: null,
      leftReps: null,
      rightWeight: null,
      rightReps: null,
    },
    foreign: { id: "foreign", rpe: 10 },
  };
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: value, progression: {} },
    { storage: [[key, JSON.stringify(recovered)]] },
  );
  assert.equal(setRows(f.render())[0].props.draft.rpe, 8);
  assert.equal(setRows(f.render()).length, 1);
  f.runEffects();
  await f.flushTimers();
  assert.equal(f.calls.find(([n]) => n === "saveBulkTrainingSet")[2].rpe, 8);
  const fresh = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: value,
    progression: {},
  });
  assert.equal(setRows(fresh.render())[0].props.draft.rpe, 9.5);
});

test("in-flight autosave and a queued edit cannot recreate a cleared account draft", async () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  const key = "tempo:bulk-workout-draft:owner1:session1";
  let release;
  f.setBlocker(new Promise((resolve) => (release = resolve)));

  setRows(f.render())[0].props.onChange({ bilateralWeight: 20, bilateralReps: 10 });
  const saving = f.flushTimers();
  assert.equal(f.calls.filter(([name]) => name === "saveBulkTrainingSet").length, 1);
  setRows(f.render())[0].props.onChange({ bilateralReps: 11 });
  assert.ok(f.storage.has(key));

  browserData.clearAccountScopedBrowserData(
    {
      get length() {
        return f.storage.size;
      },
      key: (index) => [...f.storage.keys()][index],
      removeItem: (name) => f.storage.delete(name),
    },
    null,
  );
  assert.equal(f.storage.has(key), false);
  release();
  await saving;
  await f.flushTimers();

  assert.equal(f.storage.has(key), false);
  assert.equal(f.calls.filter(([name]) => name === "saveBulkTrainingSet").length, 1);
});

test("Phase 5 RPE drawer keeps original optional choices and saves through the row's existing callback", () => {
  const updates = [];
  const props = {
    exercise: exercise(),
    set: makeSet("set", 1),
    draft: { ...makeSet("set", 1), rpe: 8 },
    saving: false,
    removing: false,
    canRemove: true,
    swipeOpen: false,
    previous: "20×10",
    onChange: (patch) => updates.push(patch),
    onDone() {},
    onRemove() {},
    onRetry() {},
    onSwipeBegin() {},
    onSwipeOpen() {},
    onSwipeClose() {},
  };
  const f = fixture(workoutSource, "WorkoutSetRow", props);
  const rpe = nodes(
    f.render(),
    (n) => n.type === "button" && n.props["aria-label"]?.includes("RPE"),
  )[0];
  assert.ok(rpe);
  assert.equal(rpe.props["aria-haspopup"], "dialog");
  assert.equal(rpe.props["aria-expanded"], false);
  assert.match(rpe.props.className, /h-12 min-w-11.*border border-input/);
  rpe.props.onClick();
  assert.equal(
    nodes(f.render(), (n) => n.type === "button" && n.props["aria-label"]?.includes("RPE"))[0]
      .props["aria-expanded"],
    true,
  );
  const choices = nodes(
    f.render(),
    (n) =>
      n.type === "button" &&
      typeof n.props["aria-pressed"] === "boolean" &&
      typeof n.props.children === "number",
  );
  assert.deepEqual(
    choices.map((n) => Number(text(n))),
    [6, 7, 7.5, 8, 8.5, 9, 9.5, 10],
  );
  find(f.render(), "9.5").props.onClick();
  find(f.render(), "Done").props.onClick();
  assert.equal(updates.at(-1).rpe, 9.5);
  find(f.render(), "Clear RPE").props.onClick();
  assert.equal(updates.at(-1).rpe, null);
  assert.match(text(f.render()), /Previous:\s+20×10/);
  f.update({ ...props, draft: { ...props.draft, rpe: null } });
  assert.ok(find(f.render(), "RPE"));
});

test("compact set badge opens all four choices without cycling and direct selection closes the picker", () => {
  for (const [setType, marker, tone] of [
    ["warmup", "W", "warn"],
    ["failure", "F", "danger"],
    ["drop", "D", "chart-2"],
    ["normal", "1", "foreground"],
  ]) {
    const updates = [];
    const f = fixture(workoutSource, "WorkoutSetRow", {
      exercise: exercise(),
      set: makeSet("set", 1),
      draft: { ...makeSet("set", 1), setType },
      saving: false,
      removing: false,
      canRemove: false,
      swipeOpen: false,
      previous: "20×10",
      onChange: (patch) => updates.push(patch),
    });
    const badge = find(f.render(), marker);
    assert.match(badge.props.className, new RegExp(`text-${tone}`));
    assert.equal(badge.props["aria-haspopup"], "dialog");
    assert.equal(badge.props["aria-expanded"], false);
    badge.props.onClick();
    assert.equal(updates.length, 0, "opening the picker must not change or save the type");
    const picker = () => nodes(f.render(), (n) => n.type === "Drawer" && n.props.open)[0];
    assert.equal(picker().props.autoFocus, true);
    assert.match(text(picker()), /Set\s+1\s+type/);
    assert.equal(find(f.render(), marker).props["aria-expanded"], true);
    const choices = nodes(picker(), (n) => n.type === "button" && "aria-pressed" in n.props);
    assert.deepEqual(
      choices.map((choice) => text(choice).trim()),
      ["Normal", "Warmup", "Failure", "Dropset"],
    );
    assert.equal(choices.filter((n) => n.props["aria-pressed"]).length, 1);
    for (const choice of choices) assert.match(choice.props.className, /min-h-12/);
    for (const [label, chosenType] of [
      ["Normal", "normal"],
      ["Warmup", "warmup"],
      ["Failure", "failure"],
      ["Dropset", "drop"],
    ]) {
      find(f.render(), marker).props.onClick();
      find(picker(), label).props.onClick();
      assert.deepEqual({ ...updates.at(-1) }, { setType: chosenType });
      assert.equal(picker(), undefined, "each selection closes the drawer");
      assert.equal(find(f.render(), marker).props["aria-expanded"], false);
    }
    assert.equal(f.calls.length, 0);
  }
});

test("direct set-type selection retains the existing autosave path and all other set values", async () => {
  const value = session({
    exercises: [
      exercise("ex1", {
        sets: [makeSet("set", 1, { bilateralWeight: 20, bilateralReps: 10, rpe: 8.5 })],
      }),
    ],
  });
  const f = fixture(workoutSource, "BulkWorkoutSessionView", { session: value, progression: {} });
  const row = fixture(workoutSource, "WorkoutSetRow", setRows(f.render())[0].props);
  find(row.render(), "1").props.onClick();
  assert.equal(f.calls.length, 0);
  find(
    nodes(row.render(), (n) => n.type === "Drawer" && n.props.open)[0],
    "Failure",
  ).props.onClick();
  await f.flushTimers();
  const saves = f.calls.filter(([name]) => name === "saveBulkTrainingSet");
  assert.equal(saves.length, 1);
  assert.equal(saves[0][2].setType, "failure");
  assert.equal(saves[0][2].bilateralWeight, 20);
  assert.equal(saves[0][2].bilateralReps, 10);
  assert.equal(saves[0][2].rpe, 8.5);
  assert.equal(nodes(f.render(), (n) => n.props.role === "timer").length, 0);
  assert.equal(
    f.calls.some(([name]) => /finish|discard/i.test(name)),
    false,
  );
});

test("compact set row keeps previous, load, reps, RPE and checkmark including bodyweight and both sides", () => {
  for (const ex of [
    exercise(),
    exercise("ex1", { isBodyweight: true }),
    exercise("ex1", { executionMode: "unilateral" }),
  ]) {
    const updates = [];
    const draft = makeSet("set", 1, {
      bilateralWeight: ex.isBodyweight ? null : 20,
      bilateralReps: 10,
      leftWeight: 12,
      leftReps: 10,
      rightWeight: 14,
      rightReps: 8,
      rpe: 8.5,
    });
    const f = fixture(workoutSource, "WorkoutSetRow", {
      exercise: ex,
      set: draft,
      draft,
      saving: false,
      removing: false,
      canRemove: false,
      swipeOpen: false,
      previous: "20×10",
      onChange: (patch) => updates.push(patch),
      onDone() {},
    });
    const grid = nodes(f.render(), (n) => n.props.className?.includes("workout-set-grid"))[0];
    assert.match(grid.props.className, /bg-primary\/5/);
    assert.match(text(grid), /Previous:\s+20×10/);
    assert.equal(
      nodes(grid, (n) => n.type === "button" && n.props["aria-haspopup"] === "dialog").length,
      2,
    );
    assert.ok(find(grid, "8.5"));
    const fields = nodes(grid, (n) => n.type === "DecimalInput");
    assert.equal(fields.length, ex.executionMode === "unilateral" ? 4 : 2);
    assert.ok(fields.every((n) => /bg-primary\/10/.test(n.props.className)));
    assert.ok(nodes(grid, (n) => n.props["aria-label"] === "Save Real press set 1").length);
    const kg = fields[0];
    assert.equal(kg.props.min, 0);
    assert.equal(kg.props.max, 1000);
    assert.equal(kg.props.value, ex.executionMode === "unilateral" ? 12 : ex.isBodyweight ? 0 : 20);
    kg.props.onChange(22.5);
    assert.deepEqual(
      updates.map((patch) => ({ ...patch })),
      [ex.executionMode === "unilateral" ? { leftWeight: 22.5 } : { bilateralWeight: 22.5 }],
    );
    f.update({
      exercise: ex,
      set: draft,
      draft: makeSet("set", 1),
      previous: "20×10",
      onChange() {},
    });
    assert.doesNotMatch(
      nodes(f.render(), (n) => n.props.className?.includes("workout-set-grid"))[0].props.className,
      /bg-primary\/5/,
    );
  }
});

test("Phase 5 add/remove set handlers keep snapshots and use the same session RPCs", async () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  await find(f.render(), "Add set").props.onClick();
  await new Promise(setImmediate);
  assert.ok(
    f.calls.some(
      ([name, id, ex]) => name === "addBulkTrainingSet" && id === "session1" && ex === "ex1",
    ),
  );
  setRows(f.render())[0].props.onRemove();
  await new Promise(setImmediate);
  assert.ok(
    f.calls.some(
      ([name, id, set]) =>
        name === "removeBulkTrainingSet" && id === "session1" && set === "ex1-s1",
    ),
  );
});

test("Phase 5 finish flushes RPE, prevents duplicate completion and invalidates Today/Progress readers", async () => {
  const value = session({
    exercises: [
      exercise("ex1", {
        sets: [
          makeSet("set", 1, { isComplete: true, bilateralWeight: 20, bilateralReps: 10, rpe: 8 }),
        ],
      }),
    ],
  });
  const f = fixture(workoutSource, "BulkWorkoutSessionView", { session: value, progression: {} });
  setRows(f.render())[0].props.onChange({ rpe: 9.5 });
  let release;
  f.setBlocker(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const finish = find(f.render(), "Finish");
  finish.props.onClick();
  assert.equal(f.calls.filter(([n]) => n === "finishBulkTrainingSession").length, 0);
  const confirm = nodes(
    f.render(),
    (n) => n.type === "AlertDialogAction" && text(n) === "Finish workout",
  )[0];
  confirm.props.onClick();
  confirm.props.onClick();
  release();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(([n]) => n === "finishBulkTrainingSession").length, 1);
  const save = f.calls.findIndex(([n]) => n === "saveBulkTrainingSet");
  assert.ok(save >= 0 && save < f.calls.findIndex(([n]) => n === "finishBulkTrainingSession"));
  assert.equal(f.calls[save][2].rpe, 9.5);
  assert.equal(f.storage.has("tempo:bulk-workout-draft:owner1:session1"), false);
  for (const key of ["bulk-training-session", "bulk-training-sessions", "bulk-progression"])
    assert.ok(f.invalidations.some((k) => k[0] === key));
  assert.equal(f.destinations.length, 0); // confirmed refetch transitions this route to completion
  assert.match(text(f.render()), /Workout saved/);
  assert.equal(find(f.render(), "Finish"), undefined);
});

test("acknowledged normalized Finish remains saved when refreshing workout readers rejects", async () => {
  let refreshes = 0;
  let failRefresh = true;
  const client = new QueryClient();
  client.invalidateQueries = async () => {
    refreshes++;
    if (failRefresh) throw new Error("refresh failed");
  };
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: session(), progression: {} },
    {
      modules: {
        "@tanstack/react-query": {
          useQueryClient: () => client,
        },
      },
    },
  );
  const confirm = finishAnyway(f);
  confirm();
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(([name]) => name === "finishBulkTrainingSession").length, 1);
  assert.equal(
    f.calls.some(
      ([kind, message]) => kind === "error" && message === "Save failed. Input preserved.",
    ),
    false,
    JSON.stringify(f.calls),
  );
  assert.ok(
    f.calls.some(([kind, message]) => kind === "success" && message === "Workout completed"),
  );
  assert.match(text(f.render()), /Workout saved\. Some workout information couldn’t refresh/);
  assert.equal(find(f.render(), "Finish"), undefined);
  const saved = session({ status: "completed", completedAt: "2026-10-03T11:00:00Z" });
  f.update({ session: saved, progression: {} });
  const summary = nodes(f.render(), (n) => n.type?.name === "CompletedWorkout")[0];
  assert.equal(summary.props.session, saved);
  confirm();
  failRefresh = false;
  f.unmount();
  const replacement = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: saved, progression: {} },
    { modules: { "@tanstack/react-query": { useQueryClient: () => client } } },
  );
  find(replacement.render(), "Refresh workout information").props.onClick();
  await new Promise(setImmediate);
  assert.equal(refreshes, 12);
  assert.equal(finishCalls(f).length, 1);
  assert.equal(finishCalls(replacement).length, 0);
  assert.doesNotMatch(text(replacement.render()), /couldn’t refresh/);
});

test("offline immediately after normalized acknowledgement leaves a saved workout and stale readers", async (t) => {
  const client = new QueryClient();
  const wasOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);
  t.after(() => {
    onlineManager.setOnline(wasOnline);
    client.clear();
  });
  const value = session();
  const activeKey = ["bulk-training-session", "active", value.bulkProfileId];
  const detailKey = ["bulk-training-session", value.id];
  client.setQueryData(activeKey, value);
  client.setQueryData(detailKey, value);
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: value, progression: {} },
    {
      storage: [[workoutDraftKey, "{}"]],
      modules: { "@tanstack/react-query": { useQueryClient: () => client } },
    },
  );
  finishAnyway(f)();
  await new Promise(setImmediate);
  const completion = workoutCompletion.readWorkoutCompletion(client, value.id);
  assert.equal(completion.phase, "saved");
  assert.equal(completion.refresh, "failed");
  assert.equal(client.getQueryData(activeKey), null);
  assert.equal(
    client.getQueryData(detailKey).status,
    "in_progress",
    "never fabricate completed detail",
  );
  assert.equal(client.getQueryState(detailKey).isInvalidated, true);
  assert.equal(f.storage.has(workoutDraftKey), false);
  assert.match(text(f.render()), /Workout saved\. Some workout information couldn’t refresh/);
  assert.doesNotMatch(text(f.render()), /Finishing/);
  assert.equal(finishCalls(f).length, 1);
});

test("paused post-acknowledgement retry leaves Finish terminal even if the viewer unmounts and returns", async (t) => {
  const client = new QueryClient();
  const wasFocused = focusManager.isFocused();
  focusManager.setFocused(false);
  const value = session();
  const key = ["bulk-training-session", value.id];
  client.setQueryData(key, value);
  const readStarted = deferred();
  const readResult = deferred();
  const observer = new QueryObserver(client, {
    queryKey: key,
    staleTime: Infinity,
    retry: 1,
    retryDelay: 0,
    queryFn: () => {
      readStarted.resolve();
      return readResult.promise;
    },
  });
  const pause = deferred();
  const stop = observer.subscribe((result) => {
    if (result.fetchStatus === "paused") pause.resolve();
  });
  t.after(() => {
    stop();
    client.clear();
    focusManager.setFocused(wasFocused);
  });
  const props = { session: value, progression: {} };
  const options = { modules: { "@tanstack/react-query": { useQueryClient: () => client } } };
  const f = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  const confirm = finishAnyway(f);
  f.runEffects();
  confirm();
  await readStarted.promise;
  assert.match(text(f.render()), /Workout saved\. Refreshing/);
  readResult.reject(new Error("network interruption"));
  await pause.promise;
  await new Promise(setImmediate);
  assert.match(text(f.render()), /couldn’t refresh/);
  f.unmount();
  const reopened = fixture(workoutSource, "BulkWorkoutSessionView", props, options);
  assert.match(text(reopened.render()), /Workout saved/);
  assert.equal(find(reopened.render(), "Finish"), undefined);
  assert.equal(finishCalls(f).length, 1);
  assert.equal(f.destinations.length, 0);
});

test("a hung post-acknowledgement query reaches its read deadline without trapping Finish", async (t) => {
  const client = new QueryClient();
  const value = session();
  const key = ["bulk-training-session", value.id];
  const readStarted = deferred();
  const slowRead = deferred();
  client.setQueryData(key, value);
  const observer = new QueryObserver(client, {
    queryKey: key,
    staleTime: Infinity,
    queryFn: () => {
      readStarted.resolve();
      return slowRead.promise;
    },
  });
  const stop = observer.subscribe(() => {});
  t.after(() => {
    stop();
    client.clear();
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: value, progression: {} },
    {
      modules: { "@tanstack/react-query": { useQueryClient: () => client } },
    },
  );
  finishAnyway(f)();
  await readStarted.promise;
  assert.match(text(f.render()), /Workout saved\. Refreshing/);
  t.mock.timers.tick(8_000);
  await new Promise(setImmediate);
  assert.match(text(f.render()), /Workout saved\. Some workout information couldn’t refresh/);
  assert.equal(finishCalls(f).length, 1);
  assert.equal(find(f.render(), "Finish"), undefined);
  f.unmount();
  slowRead.resolve({ ...value, status: "completed", completedAt: "2026-10-03T11:00:00Z" });
  await new Promise(setImmediate);
  assert.equal(client.getQueryData(key).status, "completed");
  assert.equal(f.destinations.length, 0);
  assert.deepEqual(
    f.calls.filter(([name]) => name === "success" || name === "error"),
    [["success", "Workout completed"]],
  );
});

for (const [status, ambiguous] of [
  [400, false],
  [503, true],
]) {
  test(`Finish response ${status} preserves drafts without claiming an acknowledgement`, async (t) => {
    const client = new QueryClient();
    t.after(() => client.clear());
    const f = fixture(
      workoutSource,
      "BulkWorkoutSessionView",
      { session: session(), progression: {} },
      {
        finishError: Object.assign(new Error("Finish response"), { status }),
        storage: [[workoutDraftKey, "{}"]],
        modules: { "@tanstack/react-query": { useQueryClient: () => client } },
      },
    );
    finishAnyway(f)();
    await new Promise(setImmediate);
    assert.equal(finishCalls(f).length, 1);
    assert.equal(
      f.calls.some(([name]) => name === "success"),
      false,
    );
    assert.equal(
      f.calls.some(([name]) => name === "error"),
      !ambiguous,
    );
    assert.equal(text(f.render()).includes("Couldn’t confirm completion"), ambiguous);
    assert.equal(
      workoutCompletion.readWorkoutCompletion(client, "session1").phase,
      ambiguous ? "uncertain" : "rejected",
    );
    assert.equal(f.storage.get(workoutDraftKey), "{}");
    assert.ok(find(f.render(), "Finish"));
  });
}

for (const [returnToA, rejected] of [
  [false, false],
  [true, false],
  [true, true],
]) {
  test(`late Finish ${rejected ? "failure" : "acknowledgement"} after ${returnToA ? "A → B → A" : "A → B"} cannot publish`, async (t) => {
    const value = session();
    const client = new QueryClient();
    t.after(() => client.clear());
    const f = fixture(
      workoutSource,
      "BulkWorkoutSessionView",
      { session: value, progression: {} },
      {
        storage: [[workoutDraftKey, "{}"]],
        modules: { "@tanstack/react-query": { useQueryClient: () => client } },
      },
    );
    const pending = deferred();
    f.setBlocker(pending.promise);
    finishAnyway(f)();
    await new Promise(setImmediate);
    assert.equal(finishCalls(f).length, 1);
    browserData.clearAccountScopedBrowserData(null, null);
    resetUserScopedQueries(client);
    if (returnToA) {
      browserData.clearAccountScopedBrowserData(null, null);
      resetUserScopedQueries(client);
    }
    f.storage.set(workoutDraftKey, "replacement visit");
    client.setQueryData(["bulk-training-session", "active", value.bulkProfileId], {
      id: "replacement",
    });
    if (rejected) pending.reject(new Error("Network request failed"));
    else pending.resolve();
    await new Promise(setImmediate);
    assert.equal(
      f.calls.some(([name]) => name === "success" || name === "error"),
      false,
    );
    assert.doesNotMatch(text(f.render()), /Couldn’t confirm|Workout saved/);
    assert.equal(f.storage.get(workoutDraftKey), "replacement visit");
    assert.equal(client.getQueryData(workoutCompletion.workoutCompletionKey(value.id)), undefined);
    assert.equal(
      client.getQueryData(["bulk-training-session", "active", value.bulkProfileId]).id,
      "replacement",
    );
    assert.equal(f.destinations.length, 0);
  });
}

test("Phase 5 failed saves preserve RPE draft and prevent finish; completing never fabricates missing values", async () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  f.setFail(true);
  setRows(f.render())[0].props.onChange({ bilateralWeight: 20, bilateralReps: 10, rpe: 8.5 });
  await f.flushTimers();
  const confirm = nodes(
    f.render(),
    (n) => n.type === "AlertDialogAction" && text(n) === "Finish anyway",
  )[0];
  confirm.props.onClick();
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(([n]) => n === "finishBulkTrainingSession").length, 0);
  assert.equal(setRows(f.render())[0].props.draft.rpe, 8.5);
  assert.ok(f.storage.size);
  assert.match(text(f.render()), /missing values will remain empty in history/);
});

test("Phase 5 completion uses immutable duration, working sets, actual volume and stored RPE", () => {
  const saved = session({
    status: "completed",
    completedAt: "2026-10-03T10:02:03Z",
    exercises: [
      exercise("ex1", {
        sets: [
          makeSet("s1", 1, { isComplete: true, bilateralWeight: 20, bilateralReps: 10, rpe: 9.5 }),
          makeSet("s2", 2, {
            isComplete: true,
            setType: "warmup",
            bilateralWeight: 10,
            bilateralReps: 10,
          }),
        ],
      }),
    ],
  });
  const f = fixture(workoutSource, "CompletedWorkout", { session: saved });
  assert.match(text(f.render()), /2:03/);
  assert.match(text(f.render()), /200 kg/);
  assert.match(text(f.render()), /RPE\s+9.5/);
  assert.ok(nodes(f.render(), (n) => n.type === "Link" && n.props.to === "/bulk").length);
  const missingBW = fixture(workoutSource, "CompletedWorkout", {
    session: {
      ...saved,
      bodyweightKg: null,
      exercises: [{ ...saved.exercises[0], isBodyweight: true }],
    },
  });
  assert.match(text(missingBW.render()), /Unavailable/);
});

test("Phase 5 overview selects actual next incomplete day, preserves day order, and does not guess workouts", () => {
  const plan = {
    name: "Real 3-day plan",
    days: [1, 2, 3].map((order) => ({
      id: `d${order}`,
      name: `Real day ${order}`,
      order,
      exercises: [
        {
          id: `e${order}`,
          name: `Stored exercise ${order}`,
          sets: 3,
          repMin: 8,
          repMax: 12,
          intendedUnilateralMode: "bilateral",
          isBodyweight: false,
          exerciseId: "system:press",
          notes: "Stored setup",
        },
      ],
    })),
  };
  const starts = [];
  const f = fixture(planSource, "TrainingPlanOverview", {
    plan,
    onStart: (id) => starts.push(id),
    startingDayId: null,
    workoutActive: false,
    progression: {},
    completedDayIds: new Set(["d1"]),
    weekProgress: "1/5",
  });
  assert.match(text(f.render()), /Real day 2/);
  assert.match(text(f.render()), /1\/5/);
  find(f.render(), "Start workout").props.onClick();
  assert.deepEqual(starts, ["d2"]);
  nodes(f.render(), (n) => n.type === "NativeSelect")[0].props.onChange({
    target: { value: "d3" },
  });
  assert.match(text(f.render()), /Stored exercise 3/);
  f.update({
    plan: { ...plan, days: [] },
    onStart() {},
    startingDayId: null,
    workoutActive: false,
    progression: {},
  });
  assert.match(text(f.render()), /Add workout days/);
  assert.equal(find(f.render(), "Start workout"), undefined);
});

test("Phase 5 bodyweight, unilateral and RPE do not change previous-performance or progression math", () => {
  const ex = exercise("ex1", { isBodyweight: true });
  const set = makeSet("set", 1, { bilateralWeight: 5, bilateralReps: 10, rpe: 10 });
  assert.equal(domain.sessionSetVolume(set, ex, 70), 750);
  assert.equal(domain.sessionSetVolume({ ...set, rpe: null }, ex, 70), 750);
  assert.equal(domain.sessionSetVolume(set, ex, null), null);
  const target = {
    planExerciseId: "ex1",
    exerciseId: "system:press",
    executionMode: "bilateral",
    isBodyweight: false,
    targetSets: 2,
    repMin: 8,
    repMax: 12,
  };
  const previous = (rpe) =>
    session({
      status: "completed",
      completedAt: "2026-10-03T11:00:00Z",
      exercises: [
        exercise("ex1", {
          sets: [1, 2].map((order) =>
            makeSet(`s${order}`, order, {
              isComplete: true,
              bilateralWeight: 20,
              bilateralReps: 12,
              rpe,
            }),
          ),
        }),
      ],
    });
  const lowRpe = progression.deriveBulkProgressionTargets([target], [previous(6)]);
  const highRpe = progression.deriveBulkProgressionTargets([target], [previous(10)]);
  assert.equal(lowRpe.ex1.dataStatus, "usable");
  assert.deepEqual(highRpe, lowRpe);
  const unilateral = { ...ex, executionMode: "unilateral", isBodyweight: false };
  assert.equal(
    domain.sessionSetVolume(
      { ...set, leftWeight: 10, leftReps: 8, rightWeight: 12, rightReps: 7 },
      unilateral,
    ),
    164,
  );
});

test("Phase 5 library categories cover existing metadata without duplicates or client page filtering", async () => {
  const muscles = Object.values(EXERCISE_MUSCLE_CATEGORIES).flat();
  assert.deepEqual([...muscles].sort(), [...MUSCLE_GROUPS].sort());
  assert.equal(new Set(muscles).size, muscles.length);
  const query = await read("src/lib/exercise-library-query.ts");
  assert.match(query, /query\.in\("primary_muscle", \[\.\.\.filters\.primaryMuscles\]\)/);
});

test("Phase 5 keeps original routes, goal separate from frequency, historical editing/deletion and owner security", async () => {
  assert.ok(isFocusScreen("/bulk/workout/session1"));
  assert.equal(LOG_ACTIONS.find((a) => a.key === "workout").to, "/bulk/training");
  const training = await read("src/routes/_authenticated/bulk/training.tsx");
  const today = await read("src/routes/_authenticated/bulk/index.tsx");
  for (const source of [training, today])
    assert.match(source, /weeklyWorkoutGoal: data\?\.targets\.weeklyWorkoutGoal \?\? null/);
  assert.match(training, /if \(starting\.current/);
  assert.match(training, /activeSession\.data\.id/);
  const history = await read("src/routes/_authenticated/bulk/training_.history.tsx");
  const historyView = await read("src/components/WorkoutHistory.tsx");
  assert.match(historyView, /Delete workout\?/);
  assert.match(history, /WorkoutDetail/);
  const metadata = await read("supabase/migrations/20260915120000_workout_set_metadata.sql");
  assert.match(metadata, /_rpe < 6 OR _rpe > 10 OR _rpe \* 2 <> trunc\(_rpe \* 2\)/);
  assert.match(metadata, /SECURITY DEFINER SET search_path = ''/);
  const bodyweight = await read(
    "supabase/migrations/20260923120000_snapshot_public_workout_bodyweight.sql",
  );
  assert.match(bodyweight, /IF existing_id IS NOT NULL THEN RETURN result_id/);
  assert.match(bodyweight, /w\.log_date<=_workout_date/);
  assert.doesNotMatch(planSource, /saveTargets|weeklyWorkoutGoal\s*:/);
});

test("Phase 5 plan selection keeps template/custom paths, gates AI and blocks repeated creation", async () => {
  const template = {
    id: "template1",
    slug: "real",
    name: "Stored template",
    description: "Stored description",
    experienceLevel: "beginner",
    trainingDaysPerWeek: 3,
    requiredEquipment: [],
    splitSummary: "Stored split",
    days: [],
  };
  const f = fixture(planSource, "TrainingPlanSetup", { targets: {} }, { templates: [template] });
  let release;
  f.setBlocker(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const card = nodes(
    f.render(),
    (n) => typeof n.type === "function" && n.type.name === "PlanCard",
  )[0];
  card.props.onUse();
  card.props.onUse();
  release();
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(([n]) => n === "instantiateTrainingPlan").length, 1);
  assert.equal(f.calls.find(([n]) => n === "instantiateTrainingPlan")[2], "tempo_preset");
  find(f.render(), "Build my own plan").props.onClick();
  assert.match(text(f.render()), /Start with an empty plan/);
  find(f.render(), "Create My Training Plan").props.onClick();
  await new Promise(setImmediate);
  assert.ok(f.calls.some(([n]) => n === "createEmptyTrainingPlan"));
  assert.match(planSource, /mode !== "tempo_preset"\) return/);
  assert.match(planSource, /mode === "generated"/);
  assert.match(planSource, /Coming soon/);
  assert.match(planSource, /rankTrainingPlans/);
  const blocked = fixture(
    planSource,
    "TrainingPlanSetup",
    { targets: {}, selectionDisabled: true },
    { templates: [template] },
  );
  const blockedCard = nodes(
    blocked.render(),
    (n) => typeof n.type === "function" && n.type.name === "PlanCard",
  )[0];
  assert.equal(blockedCard.props.disabled, true);
  blockedCard.props.onUse();
  find(blocked.render(), "Build my own plan").props.onClick();
  find(blocked.render(), "Create My Training Plan").props.onClick();
  await new Promise(setImmediate);
  assert.equal(blocked.calls.length, 0);
});

test("Phase 5 actual Training route starts one session, resumes its exact id and guards query errors", async () => {
  const source = await read("src/routes/_authenticated/bulk/training.tsx");
  const q = (data) => ({ data, isLoading: false, error: null, refetch() {} });
  const active = q(null),
    currentPlan = q({
      id: "real-plan",
      name: "Preserved plan",
      updatedAt: "v1",
      days: [],
      trainingDaysPerWeek: 3,
    });
  let starts = 0,
    resolveStart;
  const modules = {
    "@/components/AppShell": { AppShell: "AppShell", PageHeader: "PageHeader" },
    "@/components/HistoryBackLink": { HistoryBackLink: "HistoryBackLink" },
    "@/components/NavRows": { NavRows: "NavRows" },
    "@/components/PageSkeleton": { PageSkeleton: "PageSkeleton" },
    "@/components/TrainingSession": { TrainingSession: "TrainingSession" },
    "@/components/TrainingPlanSetup": { TrainingPlanOverview: "TrainingPlanOverview" },
    "@/lib/calc": { iso: (d) => require("date-fns").format(d, "yyyy-MM-dd") },
    "@/lib/auth": { useAuth: () => ({ user: { id: "owner" } }) },
    "@/lib/store": {
      useAppData: () => ({ targets: { weeklyWorkoutGoal: 5 }, workouts: {}, days: {} }),
      useBulkMeta: () => ({ bulkId: "owner", role: "owner" }),
      useActions: () => ({}),
    },
    "@/lib/bulk-access": { bulkPlanModeFor: () => "public", useMemberships: () => q([]) },
    "@/lib/training-plans-query": {
      useActiveTrainingPlan: () => currentPlan,
      useTrainingPlans: () => q([]),
    },
    "@/lib/bulk-progression-query": { useBulkProgressionTargets: () => q({}) },
    "@/lib/goal-metrics": {
      collectCompletedWorkouts: () => [],
      countWorkoutsInRange: () => 0,
      formatWorkoutProgress: (n, target) => `${n}/${target}`,
      mondayOf: (d) => d,
      resolveWeeklyWorkoutTarget: (a) => a.weeklyWorkoutGoal,
    },
    "@/lib/bulk-training-sessions": {
      useActiveBulkTrainingSession: () => active,
      useCompletedSessionDates: () => q([]),
      startBulkTrainingSession: async () => {
        starts++;
        await new Promise((r) => {
          resolveStart = r;
        });
        return "same-session";
      },
    },
  };
  const f = fixture(source, "Route", {}, { modules });
  let overview = nodes(f.render(), (n) => n.type === "TrainingPlanOverview")[0];
  assert.equal(overview.props.plan.name, "Preserved plan");
  assert.equal(overview.props.weekProgress, "0/5");
  overview.props.onStart("day1");
  overview.props.onStart("day1");
  assert.equal(starts, 1);
  resolveStart();
  await new Promise(setImmediate);
  assert.equal(f.destinations[0].params.sessionId, "same-session");
  active.data = { id: "existing-session", workoutDayName: "Preserved workout" };
  overview = nodes(f.render(), (n) => n.type === "TrainingPlanOverview")[0];
  assert.equal(overview.props.workoutActive, true);
  assert.match(text(f.render()), /Resume workout/);
  overview.props.onStart("different-day");
  await new Promise(setImmediate);
  assert.equal(starts, 1);
  assert.equal(f.destinations.at(-1).params.sessionId, "existing-session");
  active.data = null;
  active.error = Error("Read failed");
  overview = nodes(f.render(), (n) => n.type === "TrainingPlanOverview")[0];
  assert.equal(overview.props.workoutActive, true);
  overview.props.onStart("day1");
  assert.equal(starts, 1);
});

test("exercise transitions reveal their heading below the sticky safe-area header, without scrolling during same-exercise edits", () => {
  const scrolls = [];
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: session(), progression: {} },
    {
      browser: {
        scrollY: 600,
        getComputedStyle: () => ({ top: "47px" }),
        scrollTo: (options) => scrolls.push(options),
      },
    },
  );
  let tree = f.render();
  const header = nodes(tree, (n) => n.type === "header")[0];
  header.props.ref.current = { offsetHeight: 97 };
  const heading = nodes(tree, (n) => n.type === "p" && n.props.ref)[0];
  heading.props.ref.current = { getBoundingClientRect: () => ({ top: -200 }) };
  f.runEffects();
  assert.equal(scrolls.length, 0, "initial render does not unnecessarily scroll");
  find(tree, "Next exercise").props.onClick();
  tree = f.render();
  f.runEffects();
  assert.equal(scrolls.length, 1);
  assert.equal(scrolls[0].top, 244);
  assert.equal(scrolls[0].behavior, "instant");
  setRows(tree)[0].props.onChange({ bilateralWeight: 22.5 });
  f.render();
  f.runEffects();
  f.tick();
  f.render();
  f.runEffects();
  assert.equal(scrolls.length, 1, "autosave/elapsed updates do not reset scroll");
  find(tree, "Previous").props.onClick();
  f.render();
  f.runEffects();
  assert.equal(scrolls.length, 2);
});

test("workout rest controls escape transformed pull surfaces and retain bottom safe area and content clearance", () => {
  const f = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: session(),
    progression: {},
  });
  const tree = f.render();
  const portal = nodes(
    tree,
    (n) => typeof n.type === "function" && n.type.name === "WorkoutControlsPortal",
  )[0];
  assert.ok(portal);
  const dock = nodes(portal, (n) => n.props["aria-label"] === "Workout controls")[0];
  assert.match(dock.props.className, /fixed.*bottom-0/);
  assert.match(dock.props.className, /16px\+env\(safe-area-inset-bottom\)/);
  assert.match(tree.props.className, /184px\+env\(safe-area-inset-bottom\)/);
  assert.match(workoutSource, /createPortal\(children, container\)/);
  assert.match(workoutSource, /useEffect\(\(\) => setContainer\(document.body\), \[\]\)/);
});

test("workout controls portal has no document access or hydration markup until its client effect", () => {
  const f = fixture(workoutSource, "WorkoutControlsPortal", { children: "controls" });
  assert.equal(f.render(), null);
});

test("saving the final complete set advances the exercise and repositions its heading once", async () => {
  const scrolls = [];
  const value = session();
  value.exercises[0].sets = value.exercises[0].sets.map((s) => ({
    ...s,
    isComplete: true,
    bilateralWeight: 20,
    bilateralReps: 10,
  }));
  const f = fixture(
    workoutSource,
    "BulkWorkoutSessionView",
    { session: value, progression: {} },
    {
      browser: {
        scrollY: 600,
        getComputedStyle: () => ({ top: "47px" }),
        scrollTo: (o) => scrolls.push(o),
      },
    },
  );
  const tree = f.render();
  nodes(tree, (n) => n.type === "header")[0].props.ref.current = { offsetHeight: 97 };
  nodes(tree, (n) => n.type === "p" && n.props.ref)[0].props.ref.current = {
    getBoundingClientRect: () => ({ top: -200 }),
  };
  f.runEffects();
  setRows(tree)[1].props.onChange({ bilateralWeight: 22.5 });
  setRows(f.render())[1].props.onDone();
  await new Promise(setImmediate);
  const advanced = f.render();
  f.runEffects();
  assert.equal(
    nodes(advanced, (n) => n.type === "section" && !n.props.hidden)[0].props["aria-label"],
    "Real row",
  );
  assert.equal(scrolls.length, 1);
  assert.ok(f.calls.some(([name]) => name === "saveBulkTrainingSet"));
});

test("renumbered set snapshots preserve UUID-keyed drafts, autosave and badge positions after deletion and resume", async () => {
  const original = [
    makeSet("first", 1),
    makeSet("survivor", 2, {
      setType: "failure",
      rpe: 8,
      leftWeight: 20,
      leftReps: 12,
      rightWeight: 22,
      rightReps: 10,
      isComplete: true,
    }),
    makeSet("last", 3, { setType: "warmup" }),
  ];
  const value = session({
    exercises: [exercise("ex1", { executionMode: "unilateral", sets: original })],
  });
  const f = fixture(workoutSource, "BulkWorkoutSessionView", { session: value, progression: {} });
  f.render();
  f.runEffects();
  setRows(f.render())[1].props.onChange({ rpe: 9.5, leftReps: 13 });
  setRows(f.render())[0].props.onRemove();
  await new Promise(setImmediate);
  const renumbered = (sets) => ({
    ...value,
    exercises: [
      { ...value.exercises[0], sets: sets.map((set, index) => ({ ...set, order: index + 1 })) },
    ],
  });
  // These snapshots mirror the real RPC results verified by the database tests.
  f.update({ session: renumbered(original.slice(1)), progression: {} });
  f.render();
  f.runEffects();
  assert.deepEqual(
    setRows(f.render()).map((row) => row.props.set.order),
    [1, 2],
  );
  setRows(f.render())[1].props.onRemove();
  await new Promise(setImmediate);
  f.update({ session: renumbered([original[1]]), progression: {} });
  f.render();
  f.runEffects();
  const survivor = setRows(f.render())[0].props;
  assert.equal(survivor.set.id, "survivor");
  assert.equal(survivor.set.order, 1);
  assert.equal(survivor.draft.rpe, 9.5);
  assert.equal(survivor.draft.leftReps, 13);
  assert.equal(survivor.draft.rightReps, 10);
  assert.equal(survivor.draft.setType, "failure");
  assert.equal(survivor.set.isComplete, true);
  const row = fixture(workoutSource, "WorkoutSetRow", survivor);
  assert.ok(
    nodes(row.render(), (n) => n.props["aria-label"] === "Set 1, failure set. Change set type")
      .length,
  );
  await f.flushTimers();
  const saves = f.calls.filter(([name]) => name === "saveBulkTrainingSet");
  assert.equal(saves.length, 1);
  assert.equal(saves[0][2].id, "survivor");
  assert.equal(saves[0][2].rpe, 9.5);
  assert.equal(saves[0][2].leftReps, 13);
  assert.equal(saves[0][2].rightWeight, 22);
  assert.equal(
    saves[0][2].order,
    undefined,
    "autosave never persists a stale position from the draft",
  );
  assert.ok(
    f.invalidations.some((key) => key[0] === "bulk-training-session" && key[1] === "session1"),
  );
  await find(f.render(), "Add set").props.onClick();
  await new Promise(setImmediate);
  const resumedValue = renumbered([
    { ...original[1], rpe: 9.5, leftReps: 13 },
    makeSet("added", 2, { isExtra: true }),
  ]);
  const resumed = fixture(workoutSource, "BulkWorkoutSessionView", {
    session: resumedValue,
    progression: {},
  });
  const rows = setRows(resumed.render());
  assert.deepEqual(
    rows.map((entry) => entry.props.set.order),
    [1, 2],
  );
  assert.equal(rows[0].props.draft.rpe, 9.5);
  assert.equal(rows[1].props.draft.rpe, null);
  assert.equal(rows[1].props.set.isComplete, false);
  const newRow = fixture(workoutSource, "WorkoutSetRow", rows[1].props);
  assert.equal(
    text(
      nodes(
        newRow.render(),
        (n) => n.props["aria-label"] === "Set 2, normal set. Change set type",
      )[0],
    ),
    "2",
  );
});
