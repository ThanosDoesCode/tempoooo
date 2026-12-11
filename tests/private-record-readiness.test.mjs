import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { presentationComponent } from "./presentation-component-fixture.mjs";
import { privateHistoryReadiness } from "../src/lib/private-history-readiness.ts";
import * as personal from "../src/lib/personal-records.ts";
import * as history from "../src/lib/workout-history.ts";
import * as goals from "../src/lib/goal-metrics.ts";
import * as core from "../src/lib/progress-model-core.ts";
import * as periods from "../src/lib/progress-period.ts";
import * as calc from "../src/lib/calc.ts";
import * as dates from "date-fns";
import * as activityPages from "../src/lib/challenge-activity-data.ts";
import * as network from "../src/lib/network-errors.ts";
import * as endurance from "../src/lib/endurance-progress.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";

async function until(condition) {
  for (let i = 0; i < 100 && !condition(); i++) await setImmediate();
  assert.ok(condition(), "observer transition did not complete");
}
function client(t) {
  const c = new query.QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  c.mount();
  t.after(() => {
    c.unmount();
    c.clear();
    query.onlineManager.setOnline(true);
  });
  return c;
}
const legacy = {
  workouts: {
    old: { date: "2026-10-01", entries: [{ exercise: "Press", weight: 20, reps: [8] }] },
  },
};
function strengthModel(result, data = legacy) {
  return presentationComponent("src/lib/progress-model.ts", {
    react: { useMemo: (fn) => fn() },
    "date-fns": dates,
    "./private-history-readiness.ts": { privateHistoryReadiness },
    "./bulk-access.ts": { bulkPlanModeFor: () => "public", useMemberships: () => ({ data: [] }) },
    "./bulk-progress-query.ts": {},
    "./bulk-training-sessions.ts": { useCompletedBulkTrainingSessions: () => result },
    "./calc.ts": calc,
    "./goal-metrics.ts": goals,
    "./workout-history.ts": history,
    "./personal-records.ts": personal,
    "./progress-model-core.ts": core,
    "./progress-period.ts": periods,
    "./store.ts": { useBulkMeta: () => ({ bulkId: "profile" }), useAppData: () => data },
  }).useStrengthModel();
}
function observe(t, c, options) {
  const observer = new query.QueryObserver(c, options);
  const off = observer.subscribe(() => {});
  t.after(off);
  return observer;
}

test("initial offline query is pending/paused, never Legacy-only complete; reconnect permits successful empty history", async (t) => {
  const c = client(t);
  query.onlineManager.setOnline(false);
  let reads = 0;
  const o = observe(t, c, {
    queryKey: ["bulk-training-sessions", "a"],
    queryFn: async () => {
      reads++;
      return [];
    },
  });
  assert.equal(o.getCurrentResult().isLoading, false);
  assert.equal(o.getCurrentResult().fetchStatus, "paused");
  const paused = strengthModel(o.getCurrentResult());
  assert.equal(paused.ready, false);
  assert.equal(paused.availability.state, "offline");
  assert.equal(paused.records.length, 0);
  assert.equal(paused.workoutRecords.length, 0);
  assert.equal(reads, 0);
  query.onlineManager.setOnline(true);
  await until(() => o.getCurrentResult().status === "success");
  const loaded = strengthModel(o.getCurrentResult());
  assert.equal(reads, 1);
  assert.equal(loaded.ready, true);
  assert.equal(
    loaded.records.length,
    1,
    "known Legacy history joins only after normalized history succeeds",
  );
  assert.equal(
    strengthModel(o.getCurrentResult(), { workouts: {} }).records.length,
    0,
    "successful empty combined history is truly empty",
  );
});
test("disabled pending query is not-ready, not empty; enabled recovery loads", async (t) => {
  const c = client(t);
  const options = {
    queryKey: ["bulk-training-sessions", "a"],
    queryFn: async () => [],
    enabled: false,
  };
  const o = observe(t, c, options);
  assert.equal(o.getCurrentResult().fetchStatus, "idle");
  assert.equal(strengthModel(o.getCurrentResult()).availability.state, "not-ready");
  assert.equal(strengthModel(o.getCurrentResult()).ready, false);
  o.setOptions({ ...options, enabled: true });
  await until(() => o.getCurrentResult().status === "success");
  assert.equal(strengthModel(o.getCurrentResult()).ready, true);
});
test("failed first read has no records or first-performance conclusions; retry recovers", async (t) => {
  const c = client(t);
  let fail = true;
  const o = observe(t, c, {
    queryKey: ["bulk-training-sessions", "a"],
    queryFn: async () => {
      if (fail) throw new Error("older page unavailable");
      return [];
    },
  });
  await until(() => o.getCurrentResult().status === "error");
  const failed = strengthModel(o.getCurrentResult());
  assert.equal(failed.ready, false);
  assert.equal(failed.records.length, 0);
  assert.equal(failed.error.message, "older page unavailable");
  fail = false;
  await o.refetch();
  assert.equal(strengthModel(o.getCurrentResult()).ready, true);
});
test("validated account cache remains usable during offline revalidation and failed refresh with honest context", async (t) => {
  const c = client(t);
  let fail = false;
  const options = {
    queryKey: ["bulk-training-sessions", "a"],
    queryFn: async () => {
      if (fail) throw new Error("refresh failed");
      return [];
    },
  };
  await c.fetchQuery(options);
  query.onlineManager.setOnline(false);
  const o = observe(t, c, options);
  assert.equal(o.getCurrentResult().fetchStatus, "paused");
  let model = strengthModel(o.getCurrentResult());
  assert.equal(model.ready, true);
  assert.match(model.freshness, /Offline.*previously loaded/);
  fail = true;
  query.onlineManager.setOnline(true);
  await until(() => o.getCurrentResult().status === "error");
  model = strengthModel(o.getCurrentResult());
  assert.equal(model.ready, true);
  assert.equal(model.error, null);
  assert.match(model.freshness, /Refresh failed/);
  fail = false;
  await o.refetch();
  assert.equal(strengthModel(o.getCurrentResult()).freshness, "");
});
test("missing Legacy snapshot cannot become complete combined history despite successful normalized read", async (t) => {
  const c = client(t);
  const o = observe(t, c, { queryKey: ["bulk-training-sessions", "a"], queryFn: async () => [] });
  await until(() => o.getCurrentResult().status === "success");
  assert.equal(strengthModel(o.getCurrentResult(), null).ready, false);
});
test("offline account switch clears previous data and new account starts unavailable until success", async (t) => {
  const c = client(t);
  const a = { queryKey: ["bulk-training-sessions", "a"], queryFn: async () => [] };
  await c.fetchQuery(a);
  const o = observe(t, c, a);
  query.onlineManager.setOnline(false);
  await resetUserScopedQueries(c);
  o.setOptions({ queryKey: ["bulk-training-sessions", "b"], queryFn: async () => [] });
  assert.equal(o.getCurrentResult().data, undefined);
  assert.equal(strengthModel(o.getCurrentResult()).ready, false);
  assert.equal(c.getQueryData(a.queryKey), undefined);
  query.onlineManager.setOnline(true);
  await until(() => o.getCurrentResult().status === "success");
  assert.equal(strengthModel(o.getCurrentResult()).ready, true);
});

function enduranceScreen(challengeResult, activityResult) {
  const wrap = ({ children }) => React.createElement("div", {}, children);
  const api = presentationComponent("src/routes/_authenticated/bulk/progress_.endurance.tsx", {
    react: React,
    "@tanstack/react-router": { createFileRoute: () => (x) => x, Link: wrap },
    "@/lib/private-history-readiness": { privateHistoryReadiness },
    "@/components/AppShell": { AppShell: wrap },
    "@/components/ui-kit": {
      Card: wrap,
      DataError: ({ message }) => React.createElement("p", {}, message),
    },
    "@/components/ProgressChrome": { ProgressHeader: wrap, PeriodPicker: wrap, ProgressNav: wrap },
    "@/lib/progress-view": { useProgressPeriod: () => ["all", () => {}], chartAxis: {} },
    "@/lib/progress-period": periods,
    "@/lib/calc": calc,
    "@/lib/auth": { useAuth: () => ({ user: { id: "a" } }) },
    "@/lib/challenge": {
      useMyChallenge: () => challengeResult,
      useEnduranceActivities: () => activityResult,
      formatPace: () => "pace",
    },
    "@/lib/endurance-progress": endurance,
    recharts: Object.fromEntries(
      ["Line", "LineChart", "ResponsiveContainer", "Tooltip", "XAxis", "YAxis"].map((k) => [
        k,
        wrap,
      ]),
    ),
  });
  return renderToStaticMarkup(React.createElement(api.Route.component));
}
test("Endurance does not show No challenge on initial paused/disabled reads; successful null is distinct", async (t) => {
  const c = client(t);
  query.onlineManager.setOnline(false);
  const o = observe(t, c, { queryKey: ["challenge", "a"], queryFn: async () => null });
  let html = enduranceScreen(o.getCurrentResult(), { status: "pending", fetchStatus: "idle" });
  assert.match(html, /Offline/);
  assert.doesNotMatch(html, /No challenge yet|Total:|No activities yet/);
  query.onlineManager.setOnline(true);
  await until(() => o.getCurrentResult().status === "success");
  html = enduranceScreen(o.getCurrentResult(), { status: "pending", fetchStatus: "idle" });
  assert.match(html, /No challenge yet/);
});
test("Endurance activity readiness hides invented zero records while cached offline history stays visible", async (t) => {
  const c = client(t);
  const challenge = {
    status: "success",
    fetchStatus: "idle",
    data: { id: "challenge", start_date: "2026-10-01" },
  };
  query.onlineManager.setOnline(false);
  const options = { queryKey: ["challenge-activities", "a"], queryFn: async () => [] };
  const o = observe(t, c, options);
  let html = enduranceScreen(challenge, o.getCurrentResult());
  assert.match(html, /Offline/);
  assert.doesNotMatch(html, /Total:|No activities yet|No challenge yet/);
  query.onlineManager.setOnline(true);
  await until(() => o.getCurrentResult().status === "success");
  html = enduranceScreen(challenge, o.getCurrentResult());
  assert.match(html, /No activities yet/);
  query.onlineManager.setOnline(false);
  const refetch = o.refetch();
  void refetch.catch(() => {});
  await until(() => o.getCurrentResult().fetchStatus === "paused");
  html = enduranceScreen(challenge, o.getCurrentResult());
  assert.match(html, /previously loaded private history/);
  assert.match(html, /Total:/);
  query.onlineManager.setOnline(true);
  await refetch;
});

for (const cap of [7, 20, 21, 1000])
  test(`Endurance drains actual lookahead transport contract with row cap ${cap}`, async () => {
    const rows = Array.from({ length: 45 }, (_, i) => ({
      id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
      activity_date: "2026-10-01",
      created_at: "2026-10-01T10:00:00Z",
    }));
    let reads = 0;
    const supabase = {
      from() {
        let cursor = null;
        const q = {
          select() {
            return q;
          },
          eq() {
            return q;
          },
          order() {
            return q;
          },
          gte() {
            return q;
          },
          lte() {
            return q;
          },
          limit() {
            return q;
          },
          or(filter) {
            cursor = filter.match(/id\.gt\.([a-f0-9-]+)/)[1];
            return q;
          },
          then(resolve, reject) {
            reads++;
            return Promise.resolve({
              data: rows.filter((r) => !cursor || r.id > cursor).slice(0, Math.min(21, cap)),
              error: null,
            }).then(resolve, reject);
          },
        };
        return q;
      },
    };
    const api = presentationComponent("src/lib/challenge.ts", {
      "./auth": {},
      "date-fns": dates,
      "@tanstack/react-query": query,
      "@/integrations/supabase/client": { supabase },
      "./challenge-activity-data": activityPages,
      "./privileged-rpcs.functions": {},
    });
    const result = await api.fetchActivitiesInRange("challenge", {
      start: "2026-10-01",
      end: "2026-10-02",
    });
    assert.equal(result.length, 45);
    assert.equal(reads, Math.ceil(45 / Math.min(cap, 20)) + 1);
  });

test("Training History withholds Legacy-only rows until normalized success and keeps validated offline rows", () => {
  const wrap = ({ children }) => React.createElement("div", {}, children);
  let result = { status: "pending", fetchStatus: "paused", data: undefined };
  const api = presentationComponent("src/routes/_authenticated/bulk/training_.history.tsx", {
    react: React,
    "@tanstack/react-query": { useQueryClient: () => ({}) },
    "@tanstack/react-router": {
      createFileRoute: () => (x) => ({ ...x, useSearch: () => ({}) }),
      useNavigate: () => () => {},
      Link: wrap,
    },
    "@/components/AppShell": { AppShell: wrap, PageHeader: wrap },
    "@/components/HistoryBackLink": { HistoryBackLink: wrap },
    "@/components/WorkoutHistory": {
      WorkoutHistoryList: ({ rows }) => React.createElement("p", {}, `History rows ${rows.length}`),
      ConfirmWorkoutRemoval: wrap,
    },
    "@/components/TrainingSession": { TrainingSession: wrap },
    "@/components/ui-kit": { DataError: ({ message }) => React.createElement("p", {}, message) },
    "@/lib/bulk-training-sessions": {
      useCompletedBulkTrainingSessions: () => result,
      useActiveBulkTrainingSession: () => ({ data: null }),
      workoutHistoryInvalidationKeys: [],
    },
    "@/lib/workout-history": history,
    "@/lib/calc": calc,
    "@/lib/network-errors": network,
    "@/lib/store": {
      useAppData: () => ({ ...legacy, targets: {} }),
      useBulkMeta: () => ({ bulkId: "profile" }),
      useActions: () => ({}),
    },
    "@/lib/training-plans-query": { useActiveTrainingPlan: () => ({ data: null }) },
    "@/lib/bulk-access": { useMemberships: () => ({ data: [] }), bulkPlanModeFor: () => "public" },
    "@/lib/goal-metrics": goals,
    "@/lib/auth": { useAuth: () => ({ user: { id: "a" } }) },
  });
  const html = () => renderToStaticMarkup(React.createElement(api.Route.component));
  assert.match(html(), /Offline/);
  assert.doesNotMatch(html(), /History rows|Workout unavailable/);
  result = { status: "success", fetchStatus: "idle", data: [], dataUpdatedAt: 1 };
  assert.match(html(), /History rows 1/);
  result = { ...result, fetchStatus: "paused" };
  assert.match(html(), /previously loaded private history/);
  assert.match(html(), /History rows 1/);
});

test("placeholder data and pending payloads cannot authorize complete private records", () => {
  for (const q of [
    { status: "success", fetchStatus: "idle", data: [], isPlaceholderData: true },
    { status: "pending", fetchStatus: "idle", data: [] },
    { status: "pending", fetchStatus: "paused", data: [] },
  ])
    assert.equal(privateHistoryReadiness(q).ready, false);
});
test("Endurance repeated cursor fails instead of reporting partial evidence as complete", async () => {
  const row = {
    id: "00000000-0000-0000-0000-000000000001",
    activity_date: "2026-10-01",
    created_at: "2026-10-01T10:00:00Z",
  };
  const request = {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    order() {
      return this;
    },
    limit() {
      return this;
    },
    gte() {
      return this;
    },
    lte() {
      return this;
    },
    or() {
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve({ data: [row], error: null }).then(resolve, reject);
    },
  };
  const api = presentationComponent("src/lib/challenge.ts", {
    "./auth": {},
    "date-fns": dates,
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase: { from: () => request } },
    "./challenge-activity-data": activityPages,
    "./privileged-rpcs.functions": {},
  });
  await assert.rejects(
    api.fetchActivitiesInRange("challenge", { start: "2026-10-01", end: "2026-10-02" }),
    /cursor did not advance/,
  );
});
