import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import * as numeric from "../src/lib/numeric.ts";
import * as duration from "../src/lib/duration.ts";
import * as network from "../src/lib/network-errors.ts";
import * as history from "../src/lib/workout-history.ts";
import * as goalMetrics from "../src/lib/goal-metrics.ts";
import * as calc from "../src/lib/calc.ts";
import { DEFAULT_DATA } from "../src/lib/types.ts";
import { clearAccountScopedBrowserData } from "../src/lib/browser-data.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { accountUI, deferred } from "./account-ui-fixture.mjs";
import { sourceObservers, tick } from "./source-sync-fixture.mjs";
import {
  captureSourceScope,
  nutritionProgressKeysForDay,
  refreshSourceReaders,
} from "../src/lib/source-sync.ts";

function activityForm(t, observers, editing) {
  const { client, state } = observers;
  const activity = {
    id: "activity1",
    user_id: "owner",
    challenge_id: "challenge",
    activity_date: "2026-10-03",
    activity_type: "run",
    distance_km: 4,
    duration_seconds: 1200,
    evidence_path: null,
    note: "Original note",
  };
  const writes = [];
  const query = {
    update(fields) {
      writes.push(["update", fields]);
      return {
        eq: async () => {
          state.distance = fields.distance_km;
          return { error: null };
        },
      };
    },
    delete() {
      writes.push(["delete"]);
      return {
        eq: async () => {
          state.activity = false;
          return { error: null };
        },
      };
    },
  };
  const label = {
    Card: "Card",
    Note: "Note",
    DataError: "DataError",
    PendingLabel: "PendingLabel",
  };
  const ui = accountUI(
    editing
      ? "src/routes/_authenticated/challenge/add.tsx"
      : "src/routes/_authenticated/challenge/activity.$activityId.tsx",
    "Route",
    {
      "@tanstack/react-router": {
        createFileRoute: () => (options) => ({
          options,
          useSearch: () => ({ edit: "activity1" }),
          useParams: () => ({ activityId: "activity1" }),
        }),
      },
      "@tanstack/react-query": { useQueryClient: () => client },
      "@/integrations/supabase/client": { supabase: { from: () => query } },
      "@/lib/auth": { useAuth: () => ({ user: { id: "owner" } }) },
      "@/lib/challenge": {
        useMyChallenge: () => ({ data: { id: "challenge", timezone: "UTC" } }),
        useActivity: () => ({ data: activity }),
        useWeeks: () => ({ data: [] }),
        activityMetrics: () => ({ qualified: true, equivalent: 4, averagePace: 300 }),
        isActivityEditable: () => true,
        todayIn: () => "2026-10-03",
        qualifiedEquivalentKm: () => 4,
        formatPace: () => "5:00 min/km",
      },
      "@/lib/numeric": numeric,
      "@/lib/duration": duration,
      "@/lib/planner-query": {},
      "@/lib/network-errors": network,
      "@/lib/lovable-error-reporting": {},
      "@/lib/safe-url": { safeStravaUrl: () => null },
      "@/lib/challenge-evidence": { evidenceWeekFinalized: () => false },
      "@/lib/private-image-upload": { PRIVATE_IMAGE_MAX_BYTES: 15_000_000 },
      "@/components/Seo": {},
      "@/components/ui-kit": label,
      "@/components/TempoDateTimePicker": { TempoDatePicker: "TempoDatePicker" },
      "@/components/ChallengeEvidenceViewer": {
        ChallengeEvidenceViewer: "ChallengeEvidenceViewer",
      },
      "@/components/ui/alert-dialog": new Proxy({}, { get: (_, key) => String(key) }),
      sonner: { toast: { success() {} } },
    },
    {},
    { sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } },
  );
  t.after(() => ui.dispose());
  return { ui, writes };
}

test("actual Run correction refreshes the fresh linked Planner item", async (t) => {
  const f = sourceObservers(t);
  const own = await f.watch(f.planner.plannedItemQueryOptions("owner1", "planned-run"));
  const other = await f.watch(f.planner.plannedItemQueryOptions("other", "planned-workout"));
  const { ui, writes } = activityForm(t, f, true);
  ui.find("input")
    .find((node) => node.props.value === "4")
    .props.onChange({ target: { value: "7" } });
  const form = ui.find("form")[0];
  if (form) form.props.onSubmit({ preventDefault() {} });
  else ui.button("Save changes").props.onClick();
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(f.state.distance, 7);
  assert.equal(own().loggedDistanceKm, 7);
  assert.equal(other().sessionStatus, "in_progress");
});

test("editing only a Run note leaves linked metrics and the Streak query untouched", async (t) => {
  const f = sourceObservers(t);
  await f.watch(f.planner.plannedItemQueryOptions("owner1", "planned-run"));
  await f.watch(f.streak.streakQueryOptions("owner"));
  const before = f.calls.length;
  const { ui, writes } = activityForm(t, f, true);
  ui.find("input")
    .find((node) => node.props.value === "Original note")
    .props.onChange({ target: { value: "Edited note" } });
  ui.button("Save changes").props.onClick();
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0][1].note, "Edited note");
  assert.equal(f.calls.length, before);
});

test("actual source deletion returns a previously excluded item to Upcoming", async (t) => {
  const f = sourceObservers(t);
  f.client.setQueryData(
    ["bulk-memberships", "owner"],
    [{ role: "owner", bulk_profile_id: "owner1", is_public: true, is_active: true }],
  );
  const own = await f.watch(f.planner.plannerUpcomingQueryOptions("owner1", "2026-10-03"));
  const other = await f.watch(f.planner.plannerUpcomingQueryOptions("other", "2026-10-03"));
  assert.deepEqual(
    Array.from(own(), (row) => row.id),
    ["planned-workout"],
  );
  const { ui, writes } = activityForm(t, f, false);
  ui.button("Delete").props.onClick();
  ui.button("Delete").props.onClick();
  await tick();
  assert.deepEqual(writes, [["delete"]]);
  assert.deepEqual(Array.from(own(), (row) => row.id).sort(), ["planned-run", "planned-workout"]);
  assert.deepEqual(
    Array.from(other(), (row) => row.id),
    ["planned-workout"],
  );
});

test("post-write refresh replaces a first read already in flight and ignores its late payload", async (t) => {
  const client = new QueryClient();
  client.setQueryData(["authenticated-user"], { id: "owner" });
  const queryKey = ["planned-activities", "owner1", "item", "planned-run"];
  const old = deferred();
  let requests = 0;
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: () => (++requests === 1 ? old.promise : Promise.resolve({ loggedDistanceKm: 7 })),
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => {});
  t.after(() => {
    unsubscribe();
    client.clear();
  });
  assert.equal(requests, 1);
  assert.equal(client.getQueryData(queryKey), undefined);
  await refreshSourceReaders(client, [queryKey], captureSourceScope(client));
  assert.equal(requests, 2);
  old.resolve({ loggedDistanceKm: 4 });
  await tick();
  assert.deepEqual(client.getQueryData(queryKey), { loggedDistanceKm: 7 });
});

for (const replacement of [null, "other", "owner"]) {
  test(`acknowledged Challenge leave ${replacement ? `cannot refresh after A → B${replacement === "owner" ? " → A" : ""}` : "refreshes only the current account's Streak"}`, async (t) => {
    const f = sourceObservers(t);
    const own = await f.watch(f.streak.streakQueryOptions("owner"));
    const otherOptions = f.streak.streakQueryOptions("other");
    const other = await f.watch(otherOptions, true, own());
    const reply = deferred();
    const challenge = { id: "challenge", name: "A challenge", timezone: "UTC" };
    let writes = 0;
    const ui = accountUI("src/routes/_authenticated/challenge/terms.tsx", "Route", {
      "@tanstack/react-query": { useQueryClient: () => f.client },
      "@/lib/auth": { useAuth: () => ({ user: { id: "owner" } }) },
      "@/lib/challenge": {
        useMyChallenge: () => ({ data: challenge }),
        useChallengeMembers: () => ({ data: [] }),
        leaveChallenge: async () => {
          writes++;
          await reply.promise;
          f.state.left = true;
        },
      },
      "@/components/challenge-terms-view": { TermsCards: "TermsCards" },
      "@/lib/network-errors": network,
    });
    t.after(() => ui.dispose());
    ui.button("Leave this challenge").props.onClick();
    ui.button("Confirm and leave").props.onClick();
    assert.equal(writes, 1);
    if (replacement) {
      for (const id of replacement === "owner" ? ["other", "owner"] : ["other"]) {
        clearAccountScopedBrowserData(null, null);
        resetUserScopedQueries(f.client);
        f.client.setQueryData(["authenticated-user"], { id });
        f.auth.observeAuthIdentity(id);
        await f.watch(f.streak.streakQueryOptions(id));
      }
    }
    const before = f.calls.length;
    reply.resolve();
    await tick();
    assert.equal(writes, 1);
    assert.deepEqual(
      f.calls.slice(before).map(([name, user]) => [name, user]),
      replacement ? [] : [["recompute_streak", "owner"]],
    );
    assert.equal(
      (replacement === "other" ? other() : own()).thisWeek.rings.find((r) => r.key === "run").state,
      replacement ? "open" : "skipped",
    );
    if (!replacement) {
      assert.equal(other().thisWeek.rings.find((r) => r.key === "run").state, "open");
      assert.equal(f.client.getQueryState(otherOptions.queryKey).isInvalidated, false);
    }
  });
}

test("meal progress dependency matches only cached ranges containing the edited day and profile", (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const here = ["bulk-progress-summary", "nutrition", "owner", "2026-10-01", "2026-10-03"];
  const all = ["bulk-progress-summary", "nutrition", "owner", null, "2026-10-10"];
  const earlier = ["bulk-progress-summary", "nutrition", "owner", null, "2026-10-02"];
  const other = ["bulk-progress-summary", "nutrition", "other", null, "2026-10-10"];
  for (const key of [here, all, earlier, other]) client.setQueryData(key, []);
  assert.deepEqual(nutritionProgressKeysForDay(client, "owner", "2026-10-03"), [here, all]);
});

for (const operation of ["working set", "move across weeks", "delete"]) {
  test(`Workout History ${operation} refreshes only the affected Planner and Streak dependencies`, async (t) => {
    const f = sourceObservers(t);
    f.state.workoutStatus = "completed";
    f.state.trainClosed = true;
    const linked = await f.watch(f.planner.plannedItemQueryOptions("owner1", "planned-workout"));
    const upcoming = await f.watch(f.planner.plannerUpcomingQueryOptions("owner1", "2026-10-03"));
    const rings = await f.watch(f.streak.streakQueryOptions("owner"));
    const outside = await f.watch(f.planner.plannedItemQueryOptions("other", "planned-workout"));
    const writes = [];
    const session = {
      id: "session1",
      bulkProfileId: "owner1",
      workoutDate: "2026-10-03",
      status: "completed",
      startedAt: "2026-10-03T08:00:00Z",
      completedAt: "2026-10-03T08:40:00Z",
      workoutDayName: "Workout",
      exercises: [
        {
          name: "Squat",
          sets: [{ isComplete: true, setType: "normal", bilateralWeight: 20, bilateralReps: 10 }],
        },
      ],
    };
    const rows = [session];
    const data = { ...DEFAULT_DATA, workouts: {} };
    const ui = accountUI("src/routes/_authenticated/bulk/training_.history.tsx", "Route", {
      "@tanstack/react-query": { useQueryClient: () => f.client },
      "@tanstack/react-router": {
        createFileRoute: () => (options) => ({
          options,
          useSearch: () => ({ session: "session1" }),
        }),
      },
      "@/components/WorkoutHistory": {
        WorkoutDetail: "WorkoutDetail",
        ConfirmWorkoutRemoval: "ConfirmWorkoutRemoval",
      },
      "@/components/TrainingSession": { TrainingSession: "TrainingSession" },
      "@/lib/bulk-training-sessions": {
        useCompletedBulkTrainingSessions: () => ({
          status: "success",
          fetchStatus: "idle",
          data: rows,
        }),
        useActiveBulkTrainingSession: () => ({}),
        workoutHistoryInvalidationKeys: () => [],
        correctCompletedBulkTrainingSet: async () => writes.push("set"),
        correctCompletedBulkTrainingTime: async () => {
          writes.push("move");
          f.state.trainClosed = false;
        },
        deleteCompletedBulkTrainingSession: async () => {
          writes.push("delete");
          f.state.trainClosed = false;
          f.state.workoutStatus = null;
        },
      },
      "@/lib/workout-history": history,
      "@/lib/calc": calc,
      "@/lib/network-errors": network,
      "@/lib/store": {
        useBulkMeta: () => ({ bulkId: "owner1" }),
        useAppData: () => data,
        useActions: () => ({}),
      },
      "@/lib/training-plans-query": { useActiveTrainingPlan: () => ({}) },
      "@/lib/bulk-access": { useMemberships: () => ({}), bulkPlanModeFor: () => "public" },
      "@/lib/goal-metrics": goalMetrics,
      "@/lib/auth": { useAuth: () => ({ user: { id: "owner" } }) },
    });
    t.after(() => ui.dispose());
    const detail = ui.find("WorkoutDetail")[0].props;
    const before = f.calls.length;
    if (operation === "working set") await detail.onSaveSet({});
    else if (operation === "move across weeks")
      await detail.onSaveTime("2026-10-05", "2026-10-05T08:00", "2026-10-05T08:40");
    else detail.onDelete();
    await tick();
    assert.equal(writes.length, 1);
    const refreshed = f.calls
      .slice(before)
      .map(([name]) => name)
      .sort();
    assert.deepEqual(
      refreshed,
      operation === "working set"
        ? []
        : operation === "move across weeks"
          ? ["recompute_streak"]
          : ["planned_activities", "planner_upcoming", "recompute_streak"],
    );
    assert.equal(linked().sessionStatus, operation === "delete" ? null : "completed");
    assert.equal(
      upcoming().some((row) => row.id === "planned-workout"),
      operation === "delete",
    );
    assert.equal(outside().sessionStatus, "completed");
    assert.equal(
      rings().thisWeek.rings.find((r) => r.key === "train").state,
      operation === "working set" ? "closed" : "open",
    );
  });
}
